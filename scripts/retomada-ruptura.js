// Retomada de quem entrou pela Ruptura e ficou sem resposta (14/12/2026).
//
// Uso (da raiz do repositório, com as variáveis do Railway):
//   railway run -- node scripts/retomada-ruptura.js --casos <arquivo.json>
//       simulação (padrão): imprime os 4 últimos dígitos, o perfil e o texto.
//       Lê o Redis só para conferir o estado; não grava nem envia nada.
//   railway run -- node scripts/retomada-ruptura.js --casos <arquivo.json> --enviar --confirmo
//       envio real. Só das 9h às 20h (Brasília); fora disso recusa e avisa.
//       Só depois do ok do dono e do deploy desta versão.
//
// O arquivo de casos fica FORA do repositório (telefone é dado pessoal):
//   [{ "phone": "55...", "perfil": "geral", "tipo": "sem_resposta", "vinculoHub": "patient" }, ...]
// Tipos:
//   sem_resposta  entrou pela frase e nunca recebeu nada (ex-paciente barrada).
//                 Pede desculpa curta, responde e já leva o link.
//   followup      recebeu a primeira mensagem e não respondeu. Um toque, com o link.
//   reclamacao    reclamou de um produto que já comprou e está com a Karina.
//                 Corrige o que o agente disse de errado, sem link e sem venda,
//                 e avisa a Karina de novo. A conversa continua com ela.
//
// Número OFICIAL (Meta), casos com "canal": "oficial" (15/12/2026). Saem
// pelo Hub (/webhook/agente-oficial), só em texto livre dentro da janela de
// 24h da última mensagem dela ("janela_ate" no arquivo de casos) e das 9h às
// 20h. O Hub confere de novo e recusa se alguém já respondeu.
//   oficial_pergunta_table   perguntou o que é a Table Clinic
//   oficial_reagendar        "Quero Reagendar": a Karina assume (handoff)
//   oficial_saudade          carinho com saudade (ex-paciente)
//   oficial_coracoes         só corações
//   oficial_acolhimento      cirurgia, doença ou luto: só acolhimento, o agente sai
//   nao_responder            bot de outra empresa, ou a mesma pessoa já está
//                            sendo atendida em outro canal
//
// Os textos são fixos (o dono aprova o texto exato) e passam pelas mesmas
// travas do agente antes de sair.

import { readFileSync } from 'node:fs';
import { linkRuptura, violacaoRuptura, MOTIVO_ACESSO_ANTERIOR, ORIGEM_RUPTURA, MODO_RUPTURA } from '../src/inbound/ruptura.js';
import { FRASES_RUPTURA } from '../src/inbound/entry.js';
import { dentroDaJanelaSegura, JANELA_SEGURA } from '../src/horario.js';

// ─── Textos ────────────────────────────────────────────────────────────────

function textoValor(perfil) {
  if (perfil === 'pr') return 'Com o seu código JACOMECEI, de quem fez o Protocolo Raiz, a turma sai por R$ 297, ou 12x de R$ 30,76, até 22/12.';
  if (perfil === 'valor') return 'Até 22/12 a turma sai por R$ 397 à vista, ou 12x de R$ 41,09 no cartão, e na página você escolhe Pix ou cartão.';
  return 'Até 22/12 a turma sai por R$ 397, ou 12x de R$ 41,09.';
}

export function textoRetomada({ tipo, perfil = 'geral' }) {
  const link = linkRuptura(perfil);
  if (tipo === 'sem_resposta') {
    return [
      'Oi! Aqui é da equipe da Evelyn Liu. Desculpa a demora pra te responder.',
      'A Ruptura são 8 semanas ao vivo com a Evelyn pelo Zoom, toda segunda às 20h, a partir de 11/1. As aulas ficam gravadas e as nutricionistas da Table acompanham a turma no grupo.',
      `${textoValor(perfil)} E tem garantia até 18/1. Aqui está o link com todos os detalhes: ${link}`,
      'Se ficar alguma dúvida, me conta por aqui.',
    ].join('\n\n');
  }
  if (tipo === 'followup') {
    return [
      `Oi! Passando pra deixar o link da turma com você, caso queira ver tudo com calma: ${link}`,
      `${textoValor(perfil)} Se ficar alguma dúvida, é só me chamar aqui.`,
    ].join('\n\n');
  }
  if (tipo === 'oficial_pergunta_table') {
    return [
      'Oi! Aqui é da equipe da Evelyn Liu, desculpa a demora pra te responder.',
      'A Table Clinic é a clínica de nutrição comportamental da Evelyn, online e presencial em São Paulo. A gente olha pro que acontece antes da comida.',
      `O convite que você recebeu é pra Ruptura: 8 semanas ao vivo com a Evelyn pelo Zoom, toda segunda às 20h, a partir de 11/1, com as aulas gravadas. ${textoValor(perfil)} Aqui está o link com todos os detalhes: ${link}`,
      'Se ficar alguma dúvida, me conta por aqui.',
    ].join('\n\n');
  }
  if (tipo === 'oficial_reagendar') {
    return 'Oi! Aqui é da equipe da Evelyn Liu, desculpa a demora pra te responder. Quem cuida da agenda é a Karina, da equipe, e ela vai falar com você por aqui mesmo pra reagendar, tá?';
  }
  if (tipo === 'oficial_saudade') {
    return [
      'Oi! Que carinho receber isso, obrigada. A saudade é daqui também.',
      `Se quiser ver com calma o convite da Evelyn, os detalhes da Ruptura estão aqui: ${link}`,
      'Qualquer dúvida, é só me chamar.',
    ].join('\n\n');
  }
  if (tipo === 'oficial_coracoes') {
    return [
      'Oi! Que carinho, obrigada 🩷',
      `Se quiser ver com calma o convite da Evelyn, os detalhes da Ruptura estão aqui: ${link}`,
      'Qualquer dúvida, é só me chamar.',
    ].join('\n\n');
  }
  if (tipo === 'oficial_acolhimento') {
    return 'Oi! Aqui é da equipe da Evelyn Liu. Obrigada por contar pra gente. Desejamos que corra tudo bem e que a recuperação seja tranquila. Cuida de você agora, e quando quiser conversar, é só chamar por aqui.';
  }
  if (tipo === 'nao_responder') return '';
  if (tipo === 'reclamacao') {
    return [
      'Oi! Aqui é da equipe da Evelyn. Te devo uma correção e um pedido de desculpas: a sessão individual com a nutricionista faz parte do Protocolo Raiz, que você já comprou. Você tem direito a ela, sem precisar comprar A Ruptura.',
      'A Karina, da equipe, vai te chamar de outro número pra marcar a sua sessão.',
    ].join('\n\n');
  }
  throw new Error(`tipo desconhecido: ${tipo}`);
}

/** O que o texto tem de errado, ou null. Mesmas travas do agente + regras de texto. */
export function problemaDoTexto(texto, perfil) {
  const v = violacaoRuptura(texto, perfil);
  if (v) return v;
  if (/[—–]/.test(texto)) return 'travessao';
  const emojis = texto.match(/\p{Extended_Pictographic}/gu) || [];
  if (emojis.length > 1) return 'emoji_demais';
  return null;
}

const ultimos4 = (p) => String(p).replace(/\D/g, '').slice(-4);

/**
 * Até quando dá para mandar texto livre: o último momento das 9h às 20h antes
 * de a janela de 24h fechar. null se já passou.
 */
export function prazoOficial(janelaAte, agora = new Date()) {
  if (!janelaAte) return null;
  const fim24h = new Date(janelaAte);
  const b = new Date(fim24h.toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }));
  const deslocamento = fim24h.getTime() - b.getTime();
  const h = b.getHours();
  let prazoBR = b;
  if (h >= JANELA_SEGURA.fim) { prazoBR = new Date(b); prazoBR.setHours(JANELA_SEGURA.fim, 0, 0, 0); }
  else if (h < JANELA_SEGURA.inicio) { prazoBR = new Date(b); prazoBR.setDate(prazoBR.getDate() - 1); prazoBR.setHours(JANELA_SEGURA.fim, 0, 0, 0); }
  const prazo = new Date(prazoBR.getTime() + deslocamento);
  return prazo > agora ? prazo : null;
}
const horaBR = (d) => d.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

// ─── Estado (só leitura na simulação) ──────────────────────────────────────

async function conferir(caso, store) {
  if (caso.canal === 'oficial') {
    if (caso.tipo === 'nao_responder') return { pular: true, nota: caso.nota || 'não responder' };
    const prazo = prazoOficial(caso.janela_ate);
    if (!prazo) return { pular: true, nota: 'janela de 24h já fechou: só com modelo aprovado' };
    return { pular: false, nota: `cabe em texto livre até ${horaBR(prazo)} (Hub confere de novo)` };
  }
  if (!store) return { pular: false, nota: 'sem Redis: estado não conferido' };
  if (await store.isBlocked(caso.phone)) return { pular: true, nota: 'número bloqueado (opt-out)' };
  const temConv = await store.temConversaInbound(caso.phone);
  const estado = temConv ? await store.getInboundState(caso.phone) : {};
  const handedOff = temConv ? await store.isHandedOff(caso.phone) : false;
  const hist = temConv ? await store.getHistory(caso.phone) : [];
  const ultima = hist.at(-1);

  if (caso.tipo === 'sem_resposta') {
    if (temConv && estado.modo === MODO_RUPTURA && (estado.mensagensDoAgente || 0) > 0) {
      return { pular: true, nota: 'já foi atendida pela Ruptura depois' };
    }
    return { pular: false, nota: temConv ? `tem conversa antiga (modo ${estado.modo || 'inbound'})` : 'sem conversa no Redis' };
  }
  if (caso.tipo === 'followup') {
    if (!temConv || estado.modo !== MODO_RUPTURA) return { pular: true, nota: 'não está mais no modo ruptura' };
    if (handedOff) return { pular: true, nota: 'está com a Karina' };
    if (estado.linkEnviado) return { pular: true, nota: 'o link já foi' };
    if (ultima?.role !== 'assistant') return { pular: true, nota: 'ela respondeu: o agente conduz' };
    return { pular: false, nota: `parou na etapa ${estado.etapa}, sem resposta dela` };
  }
  if (caso.tipo === 'reclamacao') {
    if (!handedOff) return { pular: true, nota: 'não está mais com a Karina: conferir antes' };
    return { pular: false, nota: 'segue com a Karina (handoff mantido)' };
  }
  return { pular: true, nota: 'tipo desconhecido' };
}

// ─── Envio pelo número oficial (via Hub) ───────────────────────────────────

async function enviarOficial(caso, perfil, texto) {
  const hub = await import('../src/hub/client.js');
  const of = await import('../src/inbound/rupturaOficial.js');
  const assumiu = await hub.assumirOficial({ phone: caso.phone });
  if (!assumiu.ok) { console.log(`   pulado: ${assumiu.motivo || 'Hub recusou'}`); return true; }
  const envio = await hub.enviarPeloOficial({ phone: caso.phone, body: texto });
  if (!envio.ok) { console.error(`   Hub recusou o envio (${envio.motivo}): parei aqui.`); return false; }
  // Estado do agente, para a conversa seguir se ela responder.
  await of.receberEstadoRetomada({ phone: caso.phone, campanha: caso.campanha, ela: caso.ela, texto, perfil });
  if (caso.tipo === 'oficial_reagendar') {
    await hub.handoffOficial({ phone: caso.phone, motivo: 'quer_agendar', resumo: `Respondeu "${caso.ela}" ao convite da Ruptura. Já foi avisada de que você fala com ela por aqui pra reagendar.`, textoDaLead: caso.ela, campanha: caso.campanha?.nome });
  } else if (caso.tipo === 'oficial_acolhimento') {
    await hub.encerrarOficial({ phone: caso.phone, motivo: 'acolhimento_cirurgia', resumo: 'O agente acolheu e saiu da conversa, sem oferta.' });
  }
  console.log('   enviado pelo oficial.');
  return true;
}

// ─── Execução ──────────────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2);
  const iCasos = args.indexOf('--casos');
  if (iCasos < 0 || !args[iCasos + 1]) {
    console.error('Uso: node scripts/retomada-ruptura.js --casos <arquivo.json> [--enviar --confirmo]');
    process.exit(2);
  }
  const casos = JSON.parse(readFileSync(args[iCasos + 1], 'utf8'));
  const enviar = args.includes('--enviar');

  if (enviar && !args.includes('--confirmo')) {
    console.error('Envio real pede --enviar --confirmo. Nada enviado.');
    process.exit(2);
  }
  if (enviar && !dentroDaJanelaSegura()) {
    console.error(`Fora da janela de envio (${JANELA_SEGURA.inicio}h às ${JANELA_SEGURA.fim}h, Brasília). Nada enviado. Rode de novo dentro da janela.`);
    process.exit(3);
  }

  // Sem REDIS_URL a simulação roda só com os textos.
  let store = null;
  let redis = null;
  if (process.env.REDIS_URL) {
    const r = await import('../src/redis.js');
    redis = r.getRedis();
    await redis.connect().catch(() => {});
    store = await import('../src/conversation/store.js');
  } else if (enviar) {
    console.error('Envio sem REDIS_URL: rode com railway run. Nada enviado.');
    process.exit(2);
  }

  console.log(enviar ? '=== ENVIO REAL ===' : '=== SIMULAÇÃO (nada é gravado nem enviado) ===');
  let problemas = 0;
  for (const caso of casos) {
    const perfil = ['pr', 'valor', 'geral'].includes(caso.perfil) ? caso.perfil : 'geral';
    const texto = textoRetomada({ tipo: caso.tipo, perfil });
    const problema = texto ? problemaDoTexto(texto, perfil) : null;
    const conf = await conferir(caso, store);
    const canal = caso.canal === 'oficial' ? `oficial, conversa ${caso.conversa || '?'}, campanha ${caso.campanha?.id ?? '-'}` : 'inbound';
    console.log(`\n--- final ${ultimos4(caso.phone)} · ${canal} · perfil ${perfil} · ${caso.tipo} · ${conf.pular ? 'PULA' : 'envia'} (${conf.nota})${problema ? ` · TRAVA: ${problema}` : ''}`);
    if (caso.ela) console.log(`ela escreveu: ${JSON.stringify(caso.ela)}`);
    console.log(texto || '(nada)');
    if (problema) { problemas++; continue; }
    if (!enviar || conf.pular) continue;

    if (caso.canal === 'oficial') {
      const ok = await enviarOficial(caso, perfil, texto);
      if (!ok) break;
      continue;
    }

    // Envio real, um por vez, pelo número do inbound.
    const { sendInboundMessage } = await import('../src/zapi/senderInbound.js');
    if (caso.tipo === 'sem_resposta') {
      await store.setInboundMode(caso.phone, { nome: null, whatsapp: caso.phone, origem: ORIGEM_RUPTURA, ctwa: null, source: `inbound_${ORIGEM_RUPTURA}` });
      await store.addMessage(caso.phone, 'user', FRASES_RUPTURA[perfil]);
    }
    try {
      await sendInboundMessage(caso.phone, texto);
    } catch (err) {
      console.error(`   envio falhou (${err.code || err.message}): parei aqui.`);
      break;
    }
    await store.addMessage(caso.phone, 'assistant', texto);
    if (caso.tipo === 'sem_resposta') {
      await store.setInboundState(caso.phone, {
        modo: MODO_RUPTURA, perfil, vinculoHub: caso.vinculoHub || null,
        linkEnviado: true, etapa: 'link_enviado', mensagensDoAgente: 1, turnos: 0,
        ultimaRespostaEm: new Date().toISOString(), retomadaEm: new Date().toISOString(),
      });
    } else if (caso.tipo === 'followup') {
      const e = await store.getInboundState(caso.phone);
      await store.setInboundState(caso.phone, {
        linkEnviado: true, etapa: 'link_enviado', mensagensDoAgente: (e.mensagensDoAgente || 0) + 1,
        ultimaRespostaEm: new Date().toISOString(), retomadaEm: new Date().toISOString(),
      });
    } else if (caso.tipo === 'reclamacao') {
      const { notifyInbound } = await import('../src/zapi/sender.js');
      await notifyInbound({
        phone: caso.phone, origem: ORIGEM_RUPTURA, motivo: MOTIVO_ACESSO_ANTERIOR,
        briefing: 'Comprou o Protocolo Raiz e não conseguiu marcar a sessão individual. O agente disse, errado, que a sessão era da Ruptura; '
          + 'a correção já foi enviada e ela foi avisada de que você chama de outro número pra marcar a sessão.',
      }).catch(err => console.error(`   aviso para a Karina falhou: ${err.message}`));
    }
    console.log('   enviado.');
  }

  if (problemas) console.error(`\n${problemas} texto(s) barrado(s) pelas travas: corrija antes de enviar.`);
  redis?.disconnect();
  process.exit(problemas ? 1 : 0);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
