// Webhook da SEGUNDA instância Z-API (a da satisfação).
//
// ATENÇÃO AO DIVISOR DE TRÁFEGO. Uma instância Z-API tem UM webhook de entrada
// só, e esta rota passou a ser esse webhook em 16/10/2026. Antes dela, a
// entrada da instância estava apontada para a LIA (/api/whatsapp/webhook);
// decisão do Felipe de virar o apontamento para cá.
//
// Três tipos de tráfego chegam aqui, e misturá-los seria o pior resultado
// possível (paciente virando lead de captação, agente de vendas respondendo
// quem só quis agradecer):
//   - lead nova de anúncio ou story            → o agente conduz
//   - resposta de pesquisa de satisfação       → repassa para o Hub
//   - resposta do lembrete do formulário do PR → repassa para o Hub
// Mais o resíduo de quem ainda escrever para a LIA nesse número: sem frase de
// entrada, cai no repasse e chega a uma pessoa em vez de sumir.
//
// A divisão é:
//   1. tem conversa de inbound viva? → agente conduz
//   2. é a frase de entrada do anúncio/story? → agente abre conversa
//   3. qualquer outra coisa → REPASSA para o Hub (/webhook/zapi/ops), a rota
//      que já existe para "resposta no número operacional" e avisa a Karina
//
// O passo 3 não é cosmético: sem ele, apontar esta instância para cá deixaria
// toda resposta de pesquisa em silêncio. O destino é o Hub porque é lá que o
// atendimento humano desse tráfego já está escrito — não porque ele já
// recebesse esta instância antes (não recebia: era a LIA).

import axios from 'axios';
import {
  normalizePhone, isBlocked, isHandedOff, temConversaInbound,
  getHistory, enqueueMessage, dequeueMessages, getInboundState,
} from '../conversation/store.js';
import { aggregate } from '../conversation/aggregator.js';
import { detectarEntrada } from '../inbound/entry.js';
import { iniciarInbound, conduzirInbound, inboundAtivo } from '../inbound/handler.js';
import { tratarComandoInbound, ehNumeroDaEquipe } from '../inbound/comandos.js';
import { sendInboundMessage } from '../zapi/senderInbound.js';
import { audioDoPayload, transcrever, transcricaoDisponivel, PEDIDO_DE_TEXTO } from '../inbound/transcricao.js';
import { jaProcessada, registrarEntrada, travarAbertura, destravarAbertura } from '../inbound/guardas.js';
import { notifyInbound } from '../zapi/sender.js';
import { ehComprovanteConsultaEvelyn } from '../inbound/consultaEvelyn.js';
import { temAgendamento, conduzirAgendamento } from '../agendamento/conversa.js';

import { dentroDoHorario, podeResponderAgora } from '../horario.js';
const HUB_OPS_URL = process.env.ZAPI_INBOUND_FALLBACK_URL
  || 'https://crm.tableclinic.com.br/webhook/zapi/ops';
// O Hub só confere o segredo se ele estiver configurado lá. Se estiver, o
// mesmo valor precisa existir aqui, senão o repasse é descartado em silêncio
// do outro lado e a resposta de pesquisa não chega a ninguém.
const HUB_OPS_SECRET = process.env.ZAPI_OPS_WEBHOOK_SECRET || '';

// Click-to-WhatsApp sem a frase: aceita abrir conversa só pelo bloco de
// referral do Meta. Se a Z-API passar a mandar esse bloco em toda mensagem,
// desligar aqui evita que resposta de pesquisa vire lead.
const ACEITA_REFERRAL = process.env.INBOUND_ACEITA_REFERRAL !== 'false';

// Contadores das decisões do divisor de tráfego. Existem porque a falha deste
// fluxo é MUDA: nada quebra, o número só para de responder, e sem log em mãos
// não dá para saber se é falta de mensagem ou decisão errada. Sem telefone,
// sem texto — só o que a decisão foi.
const decisoes = { total: 0 };
let ultimaDecisao = null;
let ultimaEm = null;
function registrarDecisao(tipo) {
  decisoes[tipo] = (decisoes[tipo] || 0) + 1;
  decisoes.total += 1;
  ultimaDecisao = tipo;
  ultimaEm = new Date().toISOString();
}
export function statusInbound() {
  return { decisoes, ultimaDecisao, ultimaEm };
}

/** Minutos de carência depois da nossa última resposta, fora da janela. */
const CARENCIA_MIN = 30;

async function emCarencia(phone) {
  try {
    const estado = await getInboundState(phone);
    const marca = estado?.ultimaRespostaEm;
    if (!marca) return false;
    const minutos = (Date.now() - new Date(marca).getTime()) / 60000;
    return minutos >= 0 && minutos <= CARENCIA_MIN;
  } catch {
    // Estado ilegível não pode virar silêncio: a janela decide sozinha.
    return false;
  }
}


/** Repassa ao Hub o que não é conversa do inbound. Nunca lança. */
async function repassarParaOHub(body) {
  try {
    await axios.post(HUB_OPS_URL, body, {
      headers: {
        'Content-Type': 'application/json',
        ...(HUB_OPS_SECRET ? { 'x-webhook-secret': HUB_OPS_SECRET } : {}),
      },
      timeout: 10_000,
    });
    console.log('[zapi-inbound] mensagem repassada para o Hub');
  } catch (err) {
    console.error(`[zapi-inbound] repasse para o Hub falhou: ${err.message}`);
  }
}

export async function handleZapiInbound(req, res) {
  res.status(200).json({ ok: true });

  try {
    const body = req.body || {};
    if (body.type && body.type !== 'ReceivedCallback') return;
    if (body.isFromMe) return;

    const phone = normalizePhone(body.phone || body.from || body.sender || '');
    if (!phone) return;

    // REAÇÃO NÃO É MENSAGEM. Um joinha acordou o agente e gerou mensagem
    // espontânea para uma lead em 14/10/2026. Aqui a guarda nasce junto com o
    // fluxo, antes de qualquer leitura de estado, e vale para tudo.
    const ehReacao = !!(body.reaction || body.reactionMessage || body.messageReaction)
      || String(body.type || '').toLowerCase().includes('reaction')
      || String(body.messageType || '').toLowerCase().includes('reaction');
    if (ehReacao) {
      registrarDecisao('reacao_ignorada');
      console.log(`[zapi-inbound] reação ignorada de ${phone}`);
      return;
    }

    let texto = body.text?.message || (typeof body.text === 'string' ? body.text : null)
      || body.image?.caption || null;

    // ÁUDIO. Muita lead abre a conversa mandando nota de voz, e até 16/10/2026
    // isso caía no repasse — ou seja, o agente nunca atendia quem fala em vez
    // de digitar. Transcreve e segue o fluxo normal, como se fosse texto.
    //
    // A transcrição acontece ANTES de qualquer decisão de rota, porque é ela
    // que transforma "mídia sem texto" em mensagem de verdade. Nunca lança:
    // falhou, a lead recebe um pedido para escrever.
    // DEDUP. A Z-API reentrega webhook, e reentrega sem dedup é exatamente a
    // forma "a lead recebeu a mesma mensagem três vezes". Vem antes de
    // qualquer trabalho caro: transcrição e LLM custam dinheiro por repetição.
    if (await jaProcessada(body)) {
      registrarDecisao('duplicada_ignorada');
      console.log(`[zapi-inbound] mensagem repetida de ${phone} ignorada`);
      return;
    }

    const audio = !texto ? audioDoPayload(body) : null;
    if (audio) {
      if (!transcricaoDisponivel()) {
        registrarDecisao('audio_sem_transcricao');
        console.log(`[zapi-inbound] áudio de ${phone} e transcrição desligada — repassando`);
        await repassarParaOHub(body);
        return;
      }
      const transcrito = await transcrever(audio);
      if (transcrito) {
        registrarDecisao('audio_transcrito');
        texto = transcrito;
      } else {
        // Não repassa em silêncio: ela mandou áudio e merece resposta. Pedir o
        // texto é melhor que adivinhar, e melhor que esperar um humano.
        registrarDecisao('audio_ilegivel');
        console.log(`[zapi-inbound] áudio de ${phone} não transcrito — pedindo texto`);
        await sendInboundMessage(phone, PEDIDO_DE_TEXTO).catch(err =>
          console.error(`[zapi-inbound] pedido de texto falhou: ${err.message}`));
        await repassarParaOHub(body);
        return;
      }
    }

    // COMANDO DA EQUIPE antes de qualquer tratamento de lead. Sem isto, a
    // Karina mandando /retomar para ESTE número via o texto dela virar
    // conversa de lead — foi o que aconteceu em 16/10/2026.
    if (texto && ehNumeroDaEquipe(phone)) {
      const resposta = await tratarComandoInbound(texto.trim(),
        (txt) => sendInboundMessage(phone, txt, { skipDelay: true }));
      if (resposta !== null) {
        registrarDecisao('comando_da_equipe');
        await sendInboundMessage(phone, resposta, { skipDelay: true, sistema: true }).catch(err =>
          console.error(`[zapi-inbound] resposta de comando falhou: ${err.message}`));
        return;
      }
      // Não é comando: número da equipe não é lead. Não responde nada.
      registrarDecisao('equipe_sem_comando');
      console.log(`[zapi-inbound] mensagem da equipe (${phone}) sem comando — ignorada`);
      return;
    }

    // Bloqueio permanente vence tudo, inclusive o repasse: quem pediu para não
    // receber não vira notificação nem lead.
    if (await isBlocked(phone)) {
      registrarDecisao('bloqueado');
      console.log(`⛔ [zapi-inbound] ignorado de ${phone} (bloqueado)`);
      return;
    }

    // Denominador do breaker: ela falou. Conversa rápida legítima tem tantas
    // entradas quanto saídas; loop tem saída sem entrada nenhuma.
    await registrarEntrada(phone);

    const jaTemConversa = await temConversaInbound(phone);

    // ── 0. Botão "Falar com a equipe" dos modelos da Ruptura ─────────────────
    // A frase é um pedido novo e explícito. Quem recebe o convite já passou
    // pela Table, então quase sempre tem conversa antiga aqui (às vezes em
    // handoff de meses atrás), e cairia no modo antigo ou no repasse. A frase
    // abre o modo ruptura do zero; quem já está nele segue a conversa.
    if (texto && inboundAtivo()) {
      const entradaRuptura = detectarEntrada(body, texto);
      if (entradaRuptura.match && entradaRuptura.origem === 'ruptura') {
        const estadoRuptura = jaTemConversa ? await getInboundState(phone).catch(() => ({})) : {};
        if (estadoRuptura.modo !== 'ruptura' || await isHandedOff(phone)) {
          registrarDecisao('entrada_ruptura');
          console.log(`🎯 [zapi-inbound] entrada da Ruptura de ${phone}${jaTemConversa ? ' (tinha conversa antiga)' : ''}`);
          await iniciarInbound({ phone, origem: 'ruptura', ctwa: entradaRuptura.ctwa, mensagemOriginal: texto });
          return;
        }
      }
    }

    // ── 0b. Agendamento direto em curso (escolha de horário, confirmação da
    // véspera, remarcação). Vem antes da conversa de inbound e do handoff: a
    // lead de pré-consulta marcada pela Karina pode estar em handoff antigo e
    // ainda assim precisa ter a resposta da confirmação lida aqui.
    if (await temAgendamento(phone)) {
      if (!texto) {
        registrarDecisao('repasse_midia_agendamento');
        console.log(`[zapi-inbound] mídia sem texto de ${phone} no agendamento — repassando para o Hub`);
        await repassarParaOHub(body);
        return;
      }
      registrarDecisao('agendamento_direto');
      aggregate(phone, texto, processarAgendamento, `agenda:${phone}`);
      return;
    }

    // ── 1. Conversa de inbound viva ──────────────────────────────────────────
    if (jaTemConversa) {
      if (await isHandedOff(phone)) {
        // Handoff feito: a Karina assumiu. O agente não fala mais, e o Hub
        // avisa para ela não perder a mensagem.
        registrarDecisao('repasse_em_handoff');
      console.log(`[zapi-inbound] ${phone} em handoff — repassando para o Hub`);
        await repassarParaOHub(body);
        return;
      }

      // Consulta com a Evelyn: foto ou documento depois do link é o
      // comprovante. Vai para o agente (resposta fixa + venda para a Karina),
      // não para o repasse, onde ninguém diria a ela o que acontece agora.
      const estadoAtual = await getInboundState(phone).catch(() => ({}));
      if (ehComprovanteConsultaEvelyn(body, estadoAtual)) {
        registrarDecisao('comprovante_consulta_evelyn');
        console.log(`[zapi-inbound] comprovante da consulta com a Evelyn de ${phone}`);
        await conduzirInbound({ phone, mensagem: texto || '[comprovante]', history: await getHistory(phone), temImagem: true });
        return;
      }

      if (!texto) {
        // Áudio, figurinha, foto sem legenda. O agente não comenta imagem de
        // corpo, exame ou receita, e não transcreve áudio: quem resolve isso é
        // uma pessoa.
        registrarDecisao('repasse_midia');
      console.log(`[zapi-inbound] mídia sem texto de ${phone} — repassando para o Hub`);
        await repassarParaOHub(body);
        return;
      }

      // A primeira resposta sai em qualquer horário, de propósito: quem clicou
      // num anúncio às 22h está acordada e esperando. Mas o seguimento cai na
      // janela, e isso criava o pior dos mundos — o agente abria a conversa e
      // sumia no meio dela até as 8h.
      //
      // A carência resolve: conversa que teve resposta nossa nos últimos 30
      // minutos termina o lance que começou. Enquanto ela responder, a gente
      // responde; quando esfriar, cai na fila. Se ela sustentar a conversa,
      // é exatamente a conversa que a gente quer.
      //
      // Desde 27/11/2026 a resposta sai 24h (SDR_RESPOSTA_24H, horario.js);
      // a carência só volta a valer se a liberação for desligada.
      if (!podeResponderAgora() && !await emCarencia(phone)) {
        registrarDecisao('enfileirado_fora_horario');
      console.log(`⏰ [zapi-inbound] fora do horário — enfileirando ${phone}`);
        await enqueueMessage(phone, texto);
        return;
      }
      if (!dentroDoHorario()) registrarDecisao(podeResponderAgora() ? 'resposta_fora_horario' : 'carencia_fora_horario');

      registrarDecisao('conversa_em_andamento');
      aggregate(phone, texto, processarInbound, `inbound:${phone}`);
      return;
    }

    // ── 2. Entrada nova pela frase do anúncio / story ────────────────────────
    const entrada = detectarEntrada(body, texto || '');
    const entradaValida = entrada.match && (!entrada.viaReferral || ACEITA_REFERRAL);

    if (entradaValida) {
      if (!inboundAtivo()) {
        console.log(`[zapi-inbound] inbound desligado — repassando ${phone} para o Hub`);
        await repassarParaOHub(body);
        return;
      }
      registrarDecisao(`entrada_${entrada.origem}`);
      console.log(`🎯 [zapi-inbound] entrada detectada de ${phone} (origem ${entrada.origem}${entrada.viaReferral ? ', via referral' : ''})`);
      await iniciarInbound({
        phone, origem: entrada.origem, ctwa: entrada.ctwa,
        mensagemOriginal: texto || '',
      });
      return;
    }

    // ── 3. Sem frase: QUALQUER mensagem nova aqui é para o agente ────────────
    //
    // Regra do Felipe, 16/10/2026: toda mensagem nova neste número, de quem não
    // é cliente, o agente atende. Ou qualifica e converte, ou lê o assunto e
    // passa para a Karina quando for coisa que não é dele.
    //
    // A versão anterior barrava quem tivesse QUALQUER vínculo no Hub, e isso
    // tinha um furo: lead que fez o quiz há três meses existe em `leads`, não é
    // cliente nenhum, e era justamente quem a gente quer qualificar.
    //
    // O corte certo é "cliente de fato": paciente ou venda ganha. Esse teste já
    // mora dentro de iniciarInbound (bloqueioDefinitivoSdr), que avisa a Karina
    // em vez de responder. Então aqui não há mais gate — chamar é a decisão.
    //
    // Quem respondeu pesquisa de satisfação e não é paciente cai no agente: o
    // prompt manda reconhecer assunto alheio e passar para a Karina, em vez de
    // começar um pitch por cima de uma resposta de pesquisa.
    if (texto && inboundAtivo()) {
      // Duas mensagens simultâneas de um número novo abririam duas conversas
      // e mandariam duas saudações.
      if (!await travarAbertura(phone)) {
        registrarDecisao('abertura_concorrente');
        console.log(`[zapi-inbound] abertura de ${phone} já em curso — ignorando a segunda`);
        return;
      }
      registrarDecisao('lead_nova_sem_frase');
      console.log(`🎯 [zapi-inbound] mensagem nova de ${phone} — agente assume`);
      try {
        await iniciarInbound({ phone, origem: 'direto', ctwa: null, mensagemOriginal: texto });
      } finally {
        await destravarAbertura(phone);
      }
      return;
    }

    console.log(`[zapi-inbound] repassando mensagem de ${phone} para o Hub`);
    await repassarParaOHub(body);

  } catch (err) {
    console.error('❌ [zapi-inbound] erro no handler:', err.message);
  }
}

async function processarAgendamento(phone, combinada) {
  try {
    const r = await conduzirAgendamento({ phone, mensagem: combinada });
    // O estado sumiu entre a chegada e a agregação (expirou): segue o fluxo normal.
    if (!r.tratado) await processarInbound(phone, combinada);
  } catch (err) {
    console.error(`❌ [zapi-inbound] erro no agendamento de ${phone}:`, err.message);
  }
}

async function processarInbound(phone, combinada) {
  try {
    const history = await getHistory(phone);
    await conduzirInbound({ phone, mensagem: combinada, history });
  } catch (err) {
    console.error(`❌ [zapi-inbound] erro ao conduzir ${phone}:`, err.message);
  }
}

/** Fila da madrugada: processada junto com a do fluxo principal, às 8h. */
export async function processarFilaInbound(phone) {
  const messages = await dequeueMessages(phone);
  if (!messages.length) return;
  console.log(`📬 [zapi-inbound] fila de ${phone}: ${messages.length} mensagem(ns)`);
  await processarInbound(phone, messages.join('\n'));
}
