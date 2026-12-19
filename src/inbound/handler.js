// Inbound WhatsApp — agente de entrada (anúncio / story).
//
// A pessoa clica no anúncio e cai direto na conversa, sem formulário antes.
// Por isso a qualificação toda acontece aqui, e tem de ser mais robusta que a
// do SDR normal: é ela que decide se a lead merece a agenda de uma
// nutricionista. Marcar pré-consulta ruim queima horário e não fecha.
//
// A Karina agenda DE OUTRO NÚMERO. Isso muda duas coisas:
//   1. o agente precisa mapear turno E dias antes de passar a bola;
//   2. a lead precisa ser avisada de que o contato vem de outro número, ou
//      ignora achando que é golpe.
//
// O gate de handoff (turnos + dias) é aplicado em normalizarRespostaInbound,
// no código. O prompt pede, o código garante.

import {
  generateInboundFirstContact, generateInboundReply,
  fundirQualificacaoInbound, fundirDisponibilidadeInbound,
  generateConsultaEvelynFirst, generateConsultaEvelynReply,
  generateRupturaFirst, generateRupturaReply,
} from '../ai/anthropic.js';
import { MODO_RUPTURA, ORIGEM_RUPTURA, MOTIVO_COMPROU_RUPTURA, perfilDaFrase } from './ruptura.js';
import {
  MODO_CONSULTA_EVELYN, ORIGEM_CONSULTA_EVELYN, MOTIVO_VENDA_EVELYN, RESPOSTA_COMPROVANTE,
} from './consultaEvelyn.js';
import { extrairRespostasDaPagina, normalizarTexto } from './entry.js';
import {
  setInboundMode, getInboundState, setInboundState, addMessage,
  setHandedOff, isBlocked, normalizePhone, deactivateLead, getLeadData,
  temConversaInbound,
} from '../conversation/store.js';
import { sendInboundMessage, inboundConfigStatus } from '../zapi/senderInbound.js';
import { LIMITES } from './guardas.js';
import { registrar as registrarEtapa } from './funil.js';
import { limparPaginaPendente } from './paginaResgate.js';
import { acompanharFollowupEvelyn } from './followupEvelyn.js';
import { notifyInbound, notifyInboundNova } from '../zapi/sender.js';
import { agendamentoAtivo, iniciarAgendamento } from '../agendamento/conversa.js';
import { preferenciasDoInbound } from '../agendamento/regras.js';
import {
  garantirLeadCaptacaoNoHub, migrarParaPreConsulta,
  verificarElegibilidadeContatoSdr, bloqueioDefinitivoSdr,
} from '../hub/client.js';

// Desligar o fluxo inteiro com uma linha, sem depender do Railway. Mesmo
// padrão dos outros flags do projeto, pela mesma razão: quando algo dispara
// mensagem indevida, a correção precisa ser um deploy, não um painel.
const INBOUND_HARD_OFF = false;

// Teto de turnos, igual ao do SDR. Não é o circuit breaker: o breaker pega BUG
// (rajada sem a lead falar), isto pega conversa que não anda — 20 trocas sem
// chegar a turno e dias é sinal de que uma pessoa resolve melhor.
const TETO_TURNOS = Number(process.env.INBOUND_TETO_TURNOS || 20);

/**
 * Envia e trata a guarda. Breaker disparado NÃO é erro silencioso: a Karina
 * precisa saber que o número parou de responder alguém, senão descobrimos pelo
 * lead reclamando — que foi como descobrimos tudo hoje.
 */
async function enviarComGuarda(phone, texto, dados = {}) {
  try {
    await sendInboundMessage(phone, texto);
    return { enviado: true };
  } catch (err) {
    if (err.code !== 'INBOUND_CIRCUIT_BREAKER') throw err;
    console.error(`🚨 [inbound] envio barrado para ${phone}: ${err.detalhe}`);
    if (err.primeiraVez) {
      await notifyInbound({
        ...dados, phone, motivo: 'erro_tecnico',
        briefing: `🚨 TRAVA DE SEGURANÇA DISPARADA\n${err.detalhe}\n\n`
          + `O agente parou de responder este número para não mandar mensagem em rajada. `
          + `Assuma a conversa na mão e me avise para eu investigar.`,
      }).catch(() => {});
    }
    return { enviado: false, barrado: true };
  }
}

export function inboundAtivo() {
  return !INBOUND_HARD_OFF && process.env.INBOUND_SDR_ENABLED !== 'false';
}

// Rótulos legíveis para o card no Hub e para o briefing. O Hub recebe os mesmos
// campos de sempre (oqueMaisPesa, historico, saude...) — assim o card do
// inbound fica igual a qualquer outro, sem alteração nenhuma no Hub.
const LABEL_PADRAO = {
  escape: 'Come por ansiedade ou estresse (escape)',
  ciclo: 'Restrição que vira perda de controle (ciclo)',
  culpa: 'Culpa depois de comer',
  autoestima: 'Relação com o corpo e autoestima abaladas',
  rotina: 'Rotina e cansaço falam mais alto',
  saude: 'Motivação principal é saúde',
  nao_informado: 'Não informado',
};
const LABEL_TENTATIVA = {
  dieta: 'Dieta restritiva / low carb', jejum: 'Jejum intermitente',
  nutri: 'Nutricionista convencional', nutri_comp: 'Nutrição comportamental / psicologia alimentar',
  psi: 'Psicólogo ou psiquiatra', remedio: 'Medicação prescrita',
  coach: 'Coach ou programa online', cirurgia: 'Cirurgia bariátrica', nenhum: 'Nada antes',
};
const LABEL_SAUDE = {
  hipo: 'Hipotireoidismo', sop: 'SOP', ri: 'Resistência à insulina',
  diabetes: 'Diabetes tipo 2', meno: 'Menopausa', ansiedade: 'Ansiedade / depressão',
  colesterol: 'Colesterol alto', nenhuma: 'Nenhuma', nao_informado: 'Não informado',
};
const LABEL_TURNO = { manha: 'manhã', tarde: 'tarde', noite: 'noite' };
const LABEL_DIA = {
  seg: 'segunda', ter: 'terça', qua: 'quarta', qui: 'quinta',
  sex: 'sexta', sab: 'sábado', dom: 'domingo',
};

function textoDisponibilidade(d = {}) {
  const turnos = (d.turnos || []).map(t => LABEL_TURNO[t] || t);
  const dias = (d.dias || []).map(x => LABEL_DIA[x] || x);
  if (!turnos.length && !dias.length) return null;
  return [
    turnos.length ? turnos.join(' / ') : null,
    dias.length ? `nos dias: ${dias.join(', ')}` : null,
  ].filter(Boolean).join(' — ');
}

/** Campos do card no Hub, no mesmo formato que o formulário de captação usa. */
function camposParaOHub({ nome, phone, origem, qualificacao = {}, disponibilidade = {}, score, tier }) {
  const q = qualificacao;
  return {
    nome: nome || 'Lead inbound',
    whatsapp: phone,
    whats: phone,
    // DOIS campos, de propósito.
    // `origin` é o que a equipe vê e edita no card: usa a opção que já existe
    // no select da pipeline, senão alguém troca para um rótulo bonito e leva o
    // dado junto.
    // `source` é de máquina, só integração escreve, ninguém edita na tela. É
    // dele que sai o relatório de custo por origem.
    source: `inbound_${origem || 'direto'}`,
    origin: 'WhatsApp direto',
    temperatura: tier,
    tier,
    score,
    oqueMaisPesa: LABEL_PADRAO[q.padrao] || null,
    maiorDificuldade: q.dor_texto || null,
    dificuldade: q.dor_texto || null,
    historico: (q.tentativas || []).map(t => LABEL_TENTATIVA[t] || t),
    saude: (q.saude || []).map(s => LABEL_SAUDE[s] || s).join(', ') || null,
    comprometimento: q.prontidao && q.prontidao !== 'nao_informado' ? `Prontidão ${q.prontidao}` : null,
    disponibilidadeTexto: textoDisponibilidade(disponibilidade),
  };
}

/**
 * Passa a lead para a Karina: aviso, card em pré-consulta e carimbo no funil.
 * `extraBriefing` leva as respostas de quem veio da página de perguntas da bio,
 * que a Karina não veria de outro jeito.
 */
async function executarHandoff({ phone, nome, origem, r, campos, textoDaLead = '', extraBriefing = null }) {
  await setHandedOff(phone);
  await notifyInbound({
    nome, phone, origem, motivo: r.handoffMotivo,
    score: r.score, tier: r.tier, qualificacao: r.qualificacao,
    disponibilidade: r.disponibilidade, textoDaLead,
    briefing: r.sdrBriefing,
  }).catch(err => console.error('[inbound] aviso para a Karina falhou:', err.message));

  // Só handoff de agendamento move o card para pré-consulta. "Pediu a
  // Evelyn" ou "fora do roteiro" não é lead pronta para a agenda, e mover o
  // card nesses casos sujaria a pipeline com pré-consulta que não existe.
  if (r.handoffMotivo === 'pronta_para_agendar') {
    migrarCardParaAgenda({ phone, r, campos, extraBriefing });
  }

  registrarEtapa({
    phone, tipo: 'handoff', source: `inbound_${origem}`,
    nome, score: r.score, motivo: r.handoffMotivo,
  });
  if (r.handoffMotivo === MOTIVO_COMPROU_RUPTURA) {
    console.log(`💰 [ruptura] compra informada por ${phone}`);
  }
  if (r.handoffMotivo === MOTIVO_VENDA_EVELYN) {
    // Card em pré-consulta NÃO: a Evelyn não faz pré-consulta. A venda vai
    // para a Karina pelo aviso, e o carimbo acima leva o motivo para o Hub.
    console.log(`💰 [consulta-evelyn] venda informada por ${phone}`);
  }
  console.log(`🟢 [inbound] handoff ${r.handoffMotivo} para ${phone}`);
}

function migrarCardParaAgenda({ phone, r, campos, extraBriefing = null, direto = false }) {
  return migrarParaPreConsulta({
    leadData: campos,
    phone,
    turno: campos.disponibilidadeTexto,
    briefing: [
      r.sdrBriefing,
      campos.disponibilidadeTexto ? `Disponibilidade: ${campos.disponibilidadeTexto}` : null,
      extraBriefing,
      direto
        ? 'Lead do inbound WhatsApp. O agente oferece os horários da Elena e marca direto na conversa (agendamento direto).'
        : 'Lead do inbound WhatsApp. A Karina agenda a partir de outro número; a lead já foi avisada disso.',
    ].filter(Boolean).join('\n'),
  }).catch(err => console.error('[inbound] erro ao migrar card:', err.message));
}

/**
 * Agendamento direto (AGENDAMENTO_DIRETO=true): no lugar do aviso à Karina, o
 * agente oferece os horários da Elena e marca na conversa. O card vai para
 * pré-consulta igual (com o briefing completo, que alimenta a jornada) e a
 * etapa "handoff" do funil continua sendo carimbada: é a lead chegando na
 * agenda, que é o que ela mede.
 */
async function agendarDireto({ phone, nome, origem, r, campos, extraBriefing = null }) {
  registrarEtapa({
    phone, tipo: 'handoff', source: `inbound_${origem}`,
    nome, score: r.score, motivo: r.handoffMotivo,
  });
  // O card precisa existir em pré-consulta ANTES de a lead escolher o horário
  // (a reserva só marca a data nele). Aguarda, mas falha não impede a oferta:
  // a reserva também sabe criar o card.
  await migrarCardParaAgenda({ phone, r, campos, extraBriefing, direto: true });
  await iniciarAgendamento({
    phone, canal: 'inbound', nome,
    preferencias: preferenciasDoInbound(r.disponibilidade || {}),
    dadosLead: { source: `inbound_${origem || 'direto'}`, origin: 'WhatsApp direto' },
  });
  console.log(`📅 [inbound] agendamento direto iniciado para ${phone}`);
}

// Quem marcou só "Ainda não tentei nada" recebe o Protocolo Raiz como primeiro
// passo, com a porta aberta para a conversa se preferir. Medido em 06/12/2026:
// das 37 leads assim no formulário antigo (jul-out/2026), nenhuma realizou a
// pré-consulta. INBOUND_NADA_AINDA_PROTOCOLO=false no Railway desliga, sem deploy.
function nadaAindaVaiProProtocolo() {
  return process.env.INBOUND_NADA_AINDA_PROTOCOLO !== 'false';
}

/**
 * Escolhe o que a primeira mensagem faz. Nunca é handoff: a página não
 * pergunta horário, e quem decide marcar é ela, na conversa. Exportada para
 * teste.
 *   protocolo_raiz: só marcou "ainda não tentei nada"
 *   oferta:         qualificação completa (com o relato dela) → oferece a pré-consulta
 *   aprofundar:     falta o relato → uma pergunta sobre o que mais pesa
 */
export function caminhoDaPagina(pagina, qualificacao = {}, nadaAindaProtocolo = nadaAindaVaiProProtocolo()) {
  if (pagina.soNadaAinda && nadaAindaProtocolo) return 'protocolo_raiz';
  return qualificacao.completa ? 'oferta' : 'aprofundar';
}

// As respostas da página, legíveis, para o aviso e o card da Karina.
function respostasLegiveis(mensagemOriginal) {
  return String(mensagemOriginal || '')
    .split(/\r?\n/)
    .filter(l => /^\s*(j[aá] tentei|o que mais pesa|com minhas palavras|melhor hor[aá]rio)\s*:/i.test(l))
    .map(l => l.trim())
    .join('\n');
}

/**
 * Abre a conversa de quem veio da página de perguntas da bio.
 *
 * Diferenças para a abertura normal, todas de propósito:
 * - as respostas dela entram no histórico, para as rodadas seguintes lerem o
 *   que ela já respondeu;
 * - a qualificação nasce preenchida, pelo parser, não pelo modelo;
 * - a primeira mensagem já pula as perguntas respondidas: oferece a
 *   pré-consulta (ou aprofunda, se faltou o relato). O handoff fica para a
 *   conversa, quando ela aceitar e disser turno e dias.
 *
 * `resgate`: ela respondeu a página mas a mensagem não chegou; o agente chama
 * primeiro (paginaResgate.js).
 */
async function abrirPelaPagina({ phone, origem, ctwa, mensagemOriginal, pagina, resgate = false }) {
  const qualificacao = fundirQualificacaoInbound({}, {
    padrao: pagina.padrao || 'nao_informado',
    tentativas: pagina.tentativas,
    dor_texto: pagina.relato,
  });
  const disponibilidade = fundirDisponibilidadeInbound({}, {});
  const caminho = caminhoDaPagina(pagina, qualificacao);
  const nome = pagina.nome || null;
  const respostasPagina = respostasLegiveis(mensagemOriginal);

  // No resgate ela não escreveu nada no WhatsApp: o histórico diz de onde veio
  // o texto, para o modelo não falar "como você me escreveu".
  await addMessage(phone, 'user', resgate
    ? `[Respostas que ela deixou na página da bio. Ela não enviou esta mensagem pelo WhatsApp; quem chamou primeiro fomos nós.]\n${mensagemOriginal}`
    : mensagemOriginal).catch(() => {});
  await setInboundState(phone, {
    pagina: true, caminhoPagina: caminho, resgatePagina: resgate, respostasPagina,
    qualificacao, disponibilidade,
    ...(nome ? { nome } : {}),
  });

  const r = await generateInboundFirstContact({
    origem,
    pagina: { mensagemDela: mensagemOriginal, caminho, nome, resgate },
    qualificacao, disponibilidade,
  });
  if (!r.ok || !r.leadMessage) {
    console.error(`[inbound] primeira mensagem (página${resgate ? ', resgate' : ''}) vazia p/ ${phone} — nada enviado`);
    await notifyInbound({
      nome, phone, origem, motivo: 'erro_tecnico', textoDaLead: mensagemOriginal,
      briefing: resgate
        ? 'O agente falhou ao chamar quem respondeu a página de perguntas da bio e não mandou a mensagem. Ninguém falou com ela ainda; as respostas estão acima.'
        : 'O agente falhou ao responder quem veio da página de perguntas da bio. A lead está esperando resposta, e as respostas dela estão acima.',
    }).catch(() => {});
    return { ok: false, motivo: 'erro_geracao' };
  }

  // A primeira mensagem nunca é handoff, venha o que vier do modelo: a página
  // não tem horário, e marcar é decisão dela na conversa.
  r.handoff = false; r.handoffMotivo = '';
  if (caminho === 'protocolo_raiz') r.etapa = 'protocolo_raiz';
  else if (r.etapa === 'pronta' || r.etapa === 'encerrada') r.etapa = 'qualificando';

  const envio = await enviarComGuarda(phone, r.leadMessage, { nome, origem });
  if (!envio.enviado) return { ok: false, motivo: 'barrado_pela_guarda' };
  await addMessage(phone, 'assistant', r.leadMessage).catch(() => {});
  await setInboundState(phone, {
    mensagensDoAgente: 1, turnos: 0, ultimaRespostaEm: new Date().toISOString(),
    qualificacao: r.qualificacao, disponibilidade: r.disponibilidade,
    score: r.score, tier: r.tier, etapa: r.etapa,
  });

  const campos = camposParaOHub({
    nome, phone, origem,
    qualificacao: r.qualificacao, disponibilidade: r.disponibilidade,
    score: r.score, tier: r.tier,
  });
  garantirLeadCaptacaoNoHub({ leadData: campos, phone })
    .catch(err => console.warn(`[inbound] card não criado no Hub para ${phone}: ${err.message}`));

  registrarEtapa({ phone, tipo: 'conversa_iniciada', source: `inbound_${origem}` });
  if (r.qualificacao?.completa) {
    registrarEtapa({
      phone, tipo: 'qualificada', source: `inbound_${origem}`, nome, score: r.score,
    });
  }
  notifyInboundNova({ phone, origem, ctwa }).catch(() => {});

  console.log(`✅ [inbound] conversa aberta pela página com ${phone} (caminho ${caminho}${resgate ? ', RESGATE' : ''})`);
  return { ok: true, pagina: true, resgate, caminho, mensagemEnviada: r.leadMessage };
}

/**
 * Abre a conversa. Só é chamada quando detectarEntrada casou: resposta de
 * pesquisa de satisfação nunca chega aqui.
 */
/**
 * Retomada: a pessoa escreveu, ninguém respondeu, e agora o agente vai atrás.
 *
 * É iniciarInbound com a abertura trocada. Ela escreveu primeiro, então isto
 * NÃO é abordagem fria — é resposta atrasada, que é o que de fato é. O texto
 * dela, quando a Karina passa, evita que o agente pergunte o que ela já disse.
 */
export async function retomarInbound({ phone, origem = 'direto', mensagemDela = '' }) {
  return iniciarInbound({
    phone, origem, ctwa: null,
    mensagemOriginal: mensagemDela,
    retomada: { mensagemDela },
  });
}

export async function iniciarInbound({ phone, origem = 'direto', ctwa = null, mensagemOriginal = '', retomada = null, resgatePagina = false }) {
  if (!inboundAtivo()) {
    console.log(`[inbound] desligado — entrada de ${phone} ignorada`);
    return { ok: false, motivo: 'desligado' };
  }

  if (await isBlocked(phone)) {
    console.log(`⛔ [inbound] ${normalizePhone(phone)} está bloqueado — nada enviado`);
    return { ok: false, motivo: 'bloqueado' };
  }

  // Quem já é paciente da Table não pode ser tratada como lead nova de
  // captação. Só o veto definitivo do Hub bloqueia; indisponibilidade não
  // silencia o agente (mesma política fail-open do resto do SDR).
  const leadParcial = { nome: null, whatsapp: phone, source: `inbound_${origem}` };
  const eligibility = await verificarElegibilidadeContatoSdr({
    phone, leadData: leadParcial, source: `inbound_${origem}`, purpose: 'activation',
  }).catch(() => ({ allowed: true, reason: 'check indisponível' }));

  // A Ruptura convida justamente quem já é ou foi cliente (campanha
  // "Ruptura · Ex-pacientes", 14/12/2026). Pela frase do botão, paciente e
  // cliente são atendidas como qualquer convidada; o vínculo só vira estado,
  // para o agente não falar do acompanhamento e o card de captação não nascer.
  // Paciente ATIVA também: a turma é educativa e o agente não sabe nada de
  // saúde dela (o status clínico nunca sai do Hub para o modelo).
  const vinculoRuptura = origem === ORIGEM_RUPTURA && bloqueioDefinitivoSdr(eligibility) ? eligibility.reason : null;
  if (vinculoRuptura) {
    console.log(`🤝 [ruptura] ${phone} tem vínculo no Hub (${vinculoRuptura}): atendida pela Ruptura mesmo assim`);
  }

  if (bloqueioDefinitivoSdr(eligibility) && !vinculoRuptura) {
    console.warn(`🛑 [inbound] entrada bloqueada para ${phone}: ${eligibility.reason}`);
    await notifyInbound({
      phone, origem, motivo: 'ja_paciente',
      textoDaLead: mensagemOriginal,
      briefing: `Esta pessoa já tem vínculo no Hub (${eligibility.reason}). O agente não respondeu; assuma pelo número do inbound.`,
    }).catch(() => {});
    return { ok: false, motivo: 'ja_paciente' };
  }

  const ok = await setInboundMode(phone, { nome: null, whatsapp: phone, origem, ctwa, source: `inbound_${origem}` });
  if (!ok) return { ok: false, motivo: 'bloqueado' };

  // Botão "Falar com a equipe" dos modelos da Ruptura: modo próprio.
  if (origem === ORIGEM_RUPTURA) {
    return abrirRuptura({ phone, origem, ctwa, mensagemOriginal, vinculoHub: vinculoRuptura });
  }

  // Funil da primeira consulta com a Evelyn: modo próprio desde a abertura.
  if (origem === ORIGEM_CONSULTA_EVELYN) {
    await limparPaginaPendente(phone, mensagemOriginal).catch(() => {});
    return abrirConsultaEvelyn({ phone, origem, ctwa, mensagemOriginal, resgate: resgatePagina });
  }

  // Veio da página de perguntas da bio: a primeira mensagem já traz as
  // respostas. Caminho próprio, para o agente não perguntar de novo.
  const pagina = retomada ? null : extrairRespostasDaPagina(mensagemOriginal);
  if (pagina) {
    // Ela mandou (ou estamos no resgate dela): o resgate pendente sai da fila,
    // pelo telefone e pelo texto, caso tenha escrito de outro número.
    await limparPaginaPendente(phone, mensagemOriginal).catch(() => {});
    return abrirPelaPagina({ phone, origem, ctwa, mensagemOriginal, pagina, resgate: resgatePagina });
  }

  const r = await generateInboundFirstContact({ origem, retomada });
  if (!r.ok || !r.leadMessage) {
    console.error(`[inbound] primeira mensagem vazia p/ ${phone} — nada enviado`);
    await notifyInbound({
      phone, origem, motivo: 'erro_tecnico', textoDaLead: mensagemOriginal,
      briefing: 'O agente falhou ao gerar a primeira mensagem. A lead está esperando resposta.',
    }).catch(() => {});
    return { ok: false, motivo: 'erro_geracao' };
  }

  const envio = await enviarComGuarda(phone, r.leadMessage, { origem });
  if (!envio.enviado) return { ok: false, motivo: 'barrado_pela_guarda' };
  await addMessage(phone, 'assistant', r.leadMessage).catch(() => {});
  await setInboundState(phone, { mensagensDoAgente: 1, turnos: 0, ultimaRespostaEm: new Date().toISOString() });

  // Card de captação é bookkeeping: não condiciona a conversa.
  garantirLeadCaptacaoNoHub({
    leadData: camposParaOHub({ phone, origem, score: 0, tier: 'cold' }),
    phone,
  }).catch(err => console.warn(`[inbound] card não criado no Hub para ${phone}: ${err.message}`));

  notifyInboundNova({ phone, origem, ctwa }).catch(() => {});
  registrarEtapa({ phone, tipo: 'conversa_iniciada', source: `inbound_${origem}` });

  console.log(`✅ [inbound] conversa ${retomada ? 'RETOMADA' : 'aberta'} com ${phone} (origem ${origem})`);
  return { ok: true, retomada: !!retomada, mensagemEnviada: r.leadMessage };
}

/**
 * O agente ASSUME uma conversa que um humano já começou.
 *
 * Diferença para iniciarInbound: não manda mensagem nenhuma agora. Só prepara
 * o estado, para que a PRÓXIMA mensagem da lead seja conduzida normalmente.
 * Mandar boas-vindas por cima de uma conversa em andamento seria o contrário
 * do que a pessoa espera — ela já falou com gente.
 *
 * `contexto` é o que o humano já escreveu, para o agente não repetir a mesma
 * pergunta. Entra no histórico como fala do assistente, que é o que de fato foi.
 */
export async function assumirInbound({ phone, contexto = '', origem = 'direto' }) {
  if (!inboundAtivo()) return { ok: false, motivo: 'desligado' };
  if (await isBlocked(phone)) return { ok: false, motivo: 'bloqueado' };

  const eleg = await verificarElegibilidadeContatoSdr({
    phone, leadData: { nome: null, whatsapp: phone },
    source: `inbound_${origem}`, purpose: 'activation',
  }).catch(() => ({ allowed: true, reason: 'check indisponível' }));

  if (bloqueioDefinitivoSdr(eleg)) {
    return { ok: false, motivo: 'ja_paciente', detalhe: eleg.reason };
  }

  const ok = await setInboundMode(phone, {
    nome: null, whatsapp: phone, origem, ctwa: null, source: `inbound_${origem}`,
  });
  if (!ok) return { ok: false, motivo: 'bloqueado' };

  // Marca que a conversa já estava rolando: o agente não se reapresenta.
  await setInboundState(phone, { assumida: true, mensagensDoAgente: contexto ? 1 : 0 });
  if (contexto) await addMessage(phone, 'assistant', contexto).catch(() => {});

  // Confere o que FOI GRAVADO, não o que eu acho que gravei. A confirmação
  // para a Karina vale pelo que ela prova, e "assumi" sem checar o estado é
  // promessa, não prova.
  const salvo = await getInboundState(phone);
  const modoOk = await temConversaInbound(phone);
  const zapi = inboundConfigStatus();

  console.log(`🤝 [inbound] agente assumiu a conversa de ${phone} (origem ${origem})`);
  return {
    ok: true,
    diagnostico: {
      modoGravado: modoOk && salvo.assumida === true,
      envioConfigurado: zapi.configured,
      variaveisFaltando: zapi.missing,
      vinculoNoHub: eleg.hubContext,
      contextoNoHistorico: !!contexto,
    },
  };
}

/**
 * Conduz cada resposta da lead. Caminho próprio, interceptado antes da máquina
 * do SDR: score por formulário, branch Evelyn e oferta de Protocolo Raiz por
 * tier não se aplicam a quem chegou sem preencher nada.
 */
export async function conduzirInbound({ phone, mensagem, history = [], temImagem = false }) {
  if (!inboundAtivo()) {
    console.log(`[inbound] desligado — resposta de ${phone} ignorada`);
    return { ok: false, motivo: 'desligado' };
  }

  const estado = await getInboundState(phone);
  const leadData = (await getLeadData(phone)) || {};

  // Teto de turnos. Conversa que passa disso sem chegar a turno e dias não vai
  // chegar: a pessoa resolve melhor, e insistir queima a paciência da lead.
  const turnos = (estado.turnos || 0) + 1;
  await setInboundState(phone, { turnos });
  if (turnos > TETO_TURNOS) {
    await setHandedOff(phone);
    await notifyInbound({
      nome: leadData.nome, phone, origem: estado.origem, motivo: 'pediu_humano',
      score: estado.score, tier: estado.tier,
      qualificacao: estado.qualificacao, disponibilidade: estado.disponibilidade,
      textoDaLead: mensagem,
      briefing: `Teto de ${TETO_TURNOS} turnos atingido sem fechar disponibilidade. `
        + `A conversa não estava andando; assuma você.`,
    }).catch(() => {});
    registrarEtapa({
      phone, tipo: 'desqualificada', source: `inbound_${estado.origem}`,
      nome: leadData.nome, motivo: 'teto_de_turnos',
    });
    console.log(`🛑 [inbound] teto de turnos em ${phone}`);
    return { ok: false, motivo: 'teto_turnos' };
  }

  if (estado.modo === MODO_RUPTURA) {
    return conduzirRuptura({ phone, mensagem, history, estado, leadData, turnos });
  }

  if (estado.modo === MODO_CONSULTA_EVELYN) {
    return conduzirConsultaEvelyn({ phone, mensagem, history, estado, leadData, turnos, temImagem });
  }

  const r = await generateInboundReply({
    historico: history,
    mensagem,
    origem: estado.origem,
    nome: leadData.nome || '',
    qualificacao: estado.qualificacao,
    disponibilidade: estado.disponibilidade,
    mensagensDoAgente: estado.mensagensDoAgente || 0,
    assumida: estado.assumida === true,
    veioDaPagina: estado.pagina === true,
  });

  // Estado apurado é salvo ANTES de qualquer envio: se o envio falhar, o que a
  // pessoa contou não se perde, e a próxima rodada não repete as perguntas.
  await setInboundState(phone, {
    qualificacao: r.qualificacao,
    disponibilidade: r.disponibilidade,
    score: r.score,
    tier: r.tier,
    etapa: r.etapa,
    mensagensDoAgente: (estado.mensagensDoAgente || 0) + (r.leadMessage ? 1 : 0),
    // Marca a carência de 30 min: fora da janela, conversa que acabou de
    // receber resposta nossa continua em vez de cair na fila.
    ultimaRespostaEm: r.leadMessage ? new Date().toISOString() : (estado.ultimaRespostaEm || null),
  });
  if (r.nome && !leadData.nome) {
    await setInboundState(phone, { nome: r.nome });
  }

  // O card nasce como "Lead inbound" porque na abertura o nome ainda não
  // existe. Até 20/10/2026 ele só era corrigido no handoff, então toda lead
  // que respondia o nome e sumia ficava "Lead inbound" para sempre — e, com a
  // conversão onde está, isso é a maioria delas. Piorou quando o agente passou
  // a perguntar o nome na primeira mensagem: o dado chegava mais cedo e
  // continuava não saindo daqui.
  //
  // Reenviar é barato e o Hub trata: `name = COALESCE($2, name)` com $2 nunca
  // nulo, então o nome de verdade sobrescreve. `source` tem COALESCE invertido
  // lá, de propósito, então a origem da abertura não se perde.
  const nomeNovo = !!r.nome && !estado.nome && !leadData.nome;
  const qualificouAgora = r.qualificacao?.completa === true && estado.qualificacao?.completa !== true;

  // Primeira resposta: a lead falou pela primeira vez depois da abertura. É o
  // que separa "clicou no anúncio" de "entrou em conversa".
  if (turnos === 1) {
    registrarEtapa({ phone, tipo: 'primeira_resposta', source: `inbound_${estado.origem}` });
  }
  // Qualificada: gatilho de CÓDIGO (qualificacao.completa), não opinião do
  // modelo — é o mesmo campo que libera o handoff.
  if (r.qualificacao?.completa && !estado.qualificacao?.completa) {
    registrarEtapa({
      phone, tipo: 'qualificada', source: `inbound_${estado.origem}`,
      nome: r.nome || leadData.nome || null, score: r.score,
    });
  }

  const nome = r.nome || leadData.nome || estado.nome || null;
  const campos = camposParaOHub({
    nome, phone, origem: estado.origem,
    qualificacao: r.qualificacao, disponibilidade: r.disponibilidade,
    score: r.score, tier: r.tier,
  });

  // Atualiza o card no momento em que a informação aparece, não só no handoff.
  // Leva junto a qualificação, que sofria do mesmo atraso.
  if (nomeNovo || qualificouAgora) {
    garantirLeadCaptacaoNoHub({ leadData: campos, phone })
      .then(() => console.log(`[inbound] card atualizado no Hub: ${nome || '(sem nome)'} (${phone})`))
      .catch(err => console.warn(`[inbound] card não atualizado para ${phone}: ${err.message}`));
  }

  // Red flag: acolhe em uma frase e para. Nenhuma oferta, nenhum produto.
  if (r.redflag) {
    if (r.leadMessage) {
      await sendInboundMessage(phone, r.leadMessage).catch(() => {});
      await addMessage(phone, 'assistant', r.leadMessage).catch(() => {});
    }
    await setHandedOff(phone);
    await notifyInbound({
      nome, phone, origem: estado.origem, motivo: 'pediu_humano',
      score: r.score, tier: r.tier, qualificacao: r.qualificacao,
      disponibilidade: r.disponibilidade, textoDaLead: mensagem,
      briefing: `🔴 SINAL DE SOFRIMENTO — atender com prioridade.\n${r.redflagMotivo || ''}`,
    }).catch(() => {});
    console.log(`🚨 [inbound] red flag em ${phone}`);
    return r;
  }

  // Falha técnica: não inventa resposta. Passa para a Karina com o contexto.
  if (!r.ok) {
    await setHandedOff(phone);
    await notifyInbound({
      nome, phone, origem: estado.origem, motivo: 'erro_tecnico',
      score: r.score, tier: r.tier, qualificacao: r.qualificacao,
      disponibilidade: r.disponibilidade, textoDaLead: mensagem,
      briefing: 'O agente não conseguiu gerar resposta válida. A lead está esperando.',
    }).catch(() => {});
    return r;
  }

  // Agendamento direto: a mensagem de handoff do modelo ("a Karina te chama
  // de outro número") não sai; quem fala é a oferta de horários.
  const agendaDireta = r.handoff && r.handoffMotivo === 'pronta_para_agendar' && agendamentoAtivo();

  if (r.leadMessage && !agendaDireta) {
    const envio = await enviarComGuarda(phone, r.leadMessage, {
      nome, origem: estado.origem, qualificacao: r.qualificacao,
      disponibilidade: r.disponibilidade, score: r.score, tier: r.tier,
    });
    if (!envio.enviado) return { ...r, barradoPelaGuarda: true };
    await addMessage(phone, 'assistant', r.leadMessage).catch(() => {});
  }

  if (agendaDireta) {
    await agendarDireto({
      phone, nome, origem: estado.origem, r, campos,
      extraBriefing: estado.pagina
        ? [`Veio pela página de perguntas da bio${estado.resgatePagina ? ' (não mandou a mensagem; o agente chamou primeiro)' : ''}.`, estado.respostasPagina].filter(Boolean).join('\n')
        : null,
    });
    return { ...r, agendamentoDireto: true };
  }

  if (r.handoff) {
    await executarHandoff({
      phone, nome, origem: estado.origem, r, campos, textoDaLead: mensagem,
      extraBriefing: estado.pagina
        ? [`Veio pela página de perguntas da bio${estado.resgatePagina ? ' (não mandou a mensagem; o agente chamou primeiro)' : ''}.`, estado.respostasPagina].filter(Boolean).join('\n')
        : null,
    });
    return r;
  }

  // Encerrou sozinha (não quis conversar): desativa para não ficar lead viva
  // esperando resposta que não vem.
  if (r.etapa === 'encerrada') {
    await deactivateLead(phone).catch(() => {});
    registrarEtapa({
      phone, tipo: 'desqualificada', source: `inbound_${estado.origem}`,
      nome, motivo: r.qualificacao?.completa ? 'encerrou_qualificada' : 'encerrou_sem_qualificar',
    });
    console.log(`[inbound] ${phone} encerrou a conversa`);
  }

  console.log(`[inbound] ${phone} → etapa ${r.etapa} · score ${r.score} · completa ${r.qualificacao.completa}`);
  return r;
}

// ─── Modo consulta_evelyn: primeira consulta com a Evelyn (R$ 600) ──────────
//
// Mesma conversa de inbound (guardas, fila, repasse em handoff, teto de
// turnos), outro roteiro: acolhe, apresenta a consulta, manda o link quando
// ela quiser e, quando ela disser que pagou (ou mandar o comprovante), passa
// para a Karina com o motivo da venda. Não oferece pré-consulta e não agenda:
// travas em consultaEvelyn.js.

const producaoEvelyn = {
  gerarPrimeira: generateConsultaEvelynFirst,
  gerarResposta: generateConsultaEvelynReply,
};
let depEvelyn = { ...producaoEvelyn };
export function setConsultaEvelynTestDependencies(overrides = {}) { depEvelyn = { ...producaoEvelyn, ...overrides }; }
export function resetConsultaEvelynTestDependencies() { depEvelyn = { ...producaoEvelyn }; }

// O que a Karina lê no briefing da venda, além do que o modelo escreveu.
function briefingEvelyn(estado = {}, extra = '') {
  return [
    extra,
    estado.respostasPagina ? `Respostas da página:\n${estado.respostasPagina}` : null,
    estado.resgatePagina ? 'Ela não mandou a mensagem da página; o agente chamou primeiro.' : null,
  ].filter(Boolean).join('\n');
}

async function abrirConsultaEvelyn({ phone, origem, ctwa, mensagemOriginal, resgate = false }) {
  const pagina = extrairRespostasDaPagina(mensagemOriginal);
  const nome = pagina?.nome || null;
  const respostasPagina = pagina ? respostasLegiveis(mensagemOriginal) : '';
  // O que ela marcou na página vira a qualificação do card no Hub, no mesmo
  // formato de qualquer outro inbound.
  const qualificacao = pagina
    ? fundirQualificacaoInbound({}, { padrao: pagina.padrao || 'nao_informado', tentativas: pagina.tentativas, dor_texto: pagina.relato })
    : {};

  await addMessage(phone, 'user', resgate
    ? `[Respostas que ela deixou na página da consulta com a Evelyn. Ela não enviou esta mensagem pelo WhatsApp; quem chamou primeiro fomos nós.]\n${mensagemOriginal}`
    : mensagemOriginal).catch(() => {});
  await setInboundState(phone, {
    modo: MODO_CONSULTA_EVELYN, pagina: !!pagina, resgatePagina: resgate, respostasPagina,
    qualificacao, linkEnviado: false, precoApresentado: false, etapa: 'acolhimento',
    ...(nome ? { nome } : {}),
  });

  const r = await depEvelyn.gerarPrimeira({ mensagemDela: mensagemOriginal, nome, temRespostas: !!pagina, resgate });
  // Primeira mensagem nunca é handoff. Se o modelo falhou ou furou uma trava
  // logo na abertura, nada sai: a Karina é avisada e assume.
  if (!r.ok || !r.leadMessage || r.violacao) {
    console.error(`[consulta-evelyn] primeira mensagem inválida p/ ${phone} (${r.violacao || 'vazia'}) — nada enviado`);
    await notifyInbound({
      nome, phone, origem, motivo: 'erro_tecnico', textoDaLead: mensagemOriginal,
      briefing: resgate
        ? 'O agente falhou ao chamar quem respondeu a página da consulta com a Evelyn. Ninguém falou com ela ainda.'
        : 'O agente falhou ao responder quem veio da página da consulta com a Evelyn. Ela está esperando resposta.',
    }).catch(() => {});
    return { ok: false, motivo: 'erro_geracao' };
  }

  const envio = await enviarComGuarda(phone, r.leadMessage, { nome, origem });
  if (!envio.enviado) return { ok: false, motivo: 'barrado_pela_guarda' };
  await addMessage(phone, 'assistant', r.leadMessage).catch(() => {});
  await setInboundState(phone, {
    mensagensDoAgente: 1, turnos: 0, ultimaRespostaEm: new Date().toISOString(),
    etapa: r.linkEnviado ? 'link_enviado' : (r.etapa === 'encerrada' ? 'oferta' : r.etapa),
    linkEnviado: r.linkEnviado,
    precoApresentado: r.precoApresentado === true,
  });

  garantirLeadCaptacaoNoHub({ leadData: camposParaOHub({ nome, phone, origem, qualificacao, score: 0, tier: 'warm' }), phone })
    .catch(err => console.warn(`[consulta-evelyn] card não criado no Hub para ${phone}: ${err.message}`));
  registrarEtapa({ phone, tipo: 'conversa_iniciada', source: `inbound_${origem}` });
  notifyInboundNova({ phone, origem, ctwa }).catch(() => {});
  acompanharFollowupEvelyn(phone).catch(() => {});

  console.log(`✅ [consulta-evelyn] conversa aberta com ${phone}${resgate ? ' (RESGATE)' : ''}`);
  return { ok: true, modo: MODO_CONSULTA_EVELYN, resgate, mensagemEnviada: r.leadMessage };
}

async function conduzirConsultaEvelyn({ phone, mensagem, history = [], estado = {}, leadData = {}, turnos, temImagem = false }) {
  const origem = estado.origem || ORIGEM_CONSULTA_EVELYN;
  const nomeAtual = leadData.nome || estado.nome || null;
  if (turnos === 1) registrarEtapa({ phone, tipo: 'primeira_resposta', source: `inbound_${origem}` });

  // Comprovante: depois do link, foto ou documento é pagamento. Resposta fixa,
  // venda para a Karina conferir. Sem LLM.
  if (temImagem) {
    const r = {
      ok: true, leadMessage: RESPOSTA_COMPROVANTE, handoff: true, handoffMotivo: MOTIVO_VENDA_EVELYN,
      etapa: 'pago', score: estado.score ?? null, tier: estado.tier || 'hot',
      sdrBriefing: briefingEvelyn(estado, 'Mandou o comprovante (imagem/documento) depois do link. Conferir o pagamento no InfinitePay e agendar a primeira consulta com a Evelyn.'),
      qualificacao: estado.qualificacao, disponibilidade: {},
    };
    await addMessage(phone, 'user', '[comprovante enviado]').catch(() => {});
    const envio = await enviarComGuarda(phone, r.leadMessage, { nome: nomeAtual, origem });
    if (envio.enviado) await addMessage(phone, 'assistant', r.leadMessage).catch(() => {});
    await setInboundState(phone, { etapa: 'pago' });
    await executarHandoff({
      phone, nome: nomeAtual, origem, r, textoDaLead: '[comprovante]',
      campos: camposParaOHub({ nome: nomeAtual, phone, origem, qualificacao: estado.qualificacao, score: r.score, tier: r.tier }),
    });
    return r;
  }

  // O histórico guardado vai SEM a fala de agora, que entra no prompt com o
  // estado; depois ela é gravada, para a próxima rodada lembrar o que ela disse.
  const r = await depEvelyn.gerarResposta({
    historico: history,
    mensagem,
    nome: nomeAtual || '',
    respostasPagina: estado.respostasPagina || '',
    mensagensDoAgente: estado.mensagensDoAgente || 0,
    linkEnviado: estado.linkEnviado === true,
    precoApresentado: estado.precoApresentado === true,
    assumida: estado.assumida === true,
  });
  await addMessage(phone, 'user', mensagem).catch(() => {});

  const nome = r.nome || nomeAtual || null;
  await setInboundState(phone, {
    etapa: r.etapa,
    linkEnviado: r.linkEnviado === true,
    precoApresentado: r.precoApresentado === true,
    mensagensDoAgente: (estado.mensagensDoAgente || 0) + (r.leadMessage ? 1 : 0),
    ultimaRespostaEm: r.leadMessage ? new Date().toISOString() : (estado.ultimaRespostaEm || null),
    // Ela respondeu: o próximo silêncio recomeça a contagem dos toques
    // (o teto da conversa inteira fica em followupsTotal).
    followups: 0,
    ...(r.nome && !nomeAtual ? { nome: r.nome } : {}),
  });
  acompanharFollowupEvelyn(phone).catch(() => {});

  const campos = camposParaOHub({
    nome, phone, origem, qualificacao: estado.qualificacao, score: estado.score, tier: estado.tier || 'warm',
  });
  if (r.nome && !nomeAtual) {
    garantirLeadCaptacaoNoHub({ leadData: campos, phone })
      .catch(err => console.warn(`[consulta-evelyn] card não atualizado para ${phone}: ${err.message}`));
  }

  if (r.redflag) {
    if (r.leadMessage) {
      await sendInboundMessage(phone, r.leadMessage).catch(() => {});
      await addMessage(phone, 'assistant', r.leadMessage).catch(() => {});
    }
    await setHandedOff(phone);
    await notifyInbound({
      nome, phone, origem, motivo: 'pediu_humano', textoDaLead: mensagem,
      briefing: `🔴 SINAL DE SOFRIMENTO — atender com prioridade.\n${r.redflagMotivo || ''}`,
    }).catch(() => {});
    console.log(`🚨 [consulta-evelyn] red flag em ${phone}`);
    return r;
  }

  if (!r.ok) {
    await setHandedOff(phone);
    await notifyInbound({
      nome, phone, origem, motivo: 'erro_tecnico', textoDaLead: mensagem,
      briefing: briefingEvelyn(estado, 'O agente não conseguiu gerar resposta válida. Ela está esperando.'),
    }).catch(() => {});
    return r;
  }

  if (r.leadMessage) {
    const envio = await enviarComGuarda(phone, r.leadMessage, { nome, origem });
    if (!envio.enviado) return { ...r, barradoPelaGuarda: true };
    await addMessage(phone, 'assistant', r.leadMessage).catch(() => {});
  }

  if (r.handoff) {
    await executarHandoff({
      phone, nome, origem, textoDaLead: mensagem, campos,
      r: {
        ...r, score: estado.score ?? null, tier: estado.tier || 'warm',
        qualificacao: estado.qualificacao, disponibilidade: {},
        sdrBriefing: briefingEvelyn(estado, [
          r.handoffMotivo === MOTIVO_VENDA_EVELYN
            ? 'Disse que pagou a primeira consulta com a Evelyn (R$ 600). Conferir o pagamento no InfinitePay e agendar.'
            : null,
          r.sdrBriefing,
        ].filter(Boolean).join('\n')),
      },
    });
    return r;
  }

  if (r.etapa === 'encerrada') {
    await deactivateLead(phone).catch(() => {});
    registrarEtapa({ phone, tipo: 'desqualificada', source: `inbound_${origem}`, nome, motivo: 'nao_quis_consulta_evelyn' });
    console.log(`[consulta-evelyn] ${phone} encerrou a conversa`);
  }

  console.log(`[consulta-evelyn] ${phone} → etapa ${r.etapa} · link ${r.linkEnviado ? 'enviado' : 'não enviado'}`);
  return r;
}

// ─── Modo ruptura: A Ruptura (turma de 8 semanas com a Evelyn) ──────────────
//
// Quem chega aqui tocou em "Falar com a equipe" num modelo da Ruptura. Mesma
// conversa de inbound (guardas, fila, repasse em handoff, teto de turnos),
// outro roteiro: tira dúvidas, manda o link da página quando ela quiser e,
// quando ela diz que comprou ou trava no pagamento, passa para a Karina. A
// compra é na página; travas em ruptura.js.

const producaoRuptura = { gerarPrimeira: generateRupturaFirst, gerarResposta: generateRupturaReply };
let depRuptura = { ...producaoRuptura };
export function setRupturaTestDependencies(overrides = {}) { depRuptura = { ...producaoRuptura, ...overrides }; }
export function resetRupturaTestDependencies() { depRuptura = { ...producaoRuptura }; }

const PERFIL_ROTULO = {
  pr: 'Comprou o Protocolo Raiz (código JACOMECEI, R$ 297).',
  valor: 'Fez pré-consulta e disse na pesquisa que o valor pesou.',
  geral: 'Já passou pela Table (pré-consulta ou quiz).',
};
const VINCULO_ROTULO = {
  patient: 'Tem cadastro de paciente no Hub (confira lá se está em acompanhamento).',
  converted_or_won: 'Já é cliente no Hub (venda ganha).',
};
function rotuloRuptura(perfil, vinculoHub) {
  return [PERFIL_ROTULO[perfil] || PERFIL_ROTULO.geral, VINCULO_ROTULO[vinculoHub]].filter(Boolean).join(' ');
}

async function abrirRuptura({ phone, origem, ctwa, mensagemOriginal, vinculoHub = null }) {
  const perfil = perfilDaFrase(normalizarTexto(mensagemOriginal));
  const clienteTable = !!vinculoHub;
  await addMessage(phone, 'user', mensagemOriginal).catch(() => {});
  await setInboundState(phone, { modo: MODO_RUPTURA, perfil, linkEnviado: false, etapa: 'acolhimento', vinculoHub });

  const r = await depRuptura.gerarPrimeira({ mensagemDela: mensagemOriginal, perfil, clienteTable });
  // Furou trava: normalizarRespostaRuptura já trocou pela resposta segura
  // (fatos fixos e o link), e ela sai: ninguém fica sem resposta. Só falha
  // técnica (sem JSON, sem texto) deixa de mandar, e aí a Karina é avisada.
  if (!r.ok || !r.leadMessage) {
    console.error(`[ruptura] primeira mensagem inválida p/ ${phone} (vazia) — nada enviado`);
    await notifyInbound({
      phone, origem, motivo: 'erro_tecnico', textoDaLead: mensagemOriginal,
      briefing: `O agente falhou ao responder quem tocou em "Falar com a equipe" no convite da Ruptura. ${rotuloRuptura(perfil, vinculoHub)} Ela está esperando resposta.`,
    }).catch(() => {});
    return { ok: false, motivo: 'erro_geracao' };
  }

  const envio = await enviarComGuarda(phone, r.leadMessage, { origem });
  if (!envio.enviado) return { ok: false, motivo: 'barrado_pela_guarda' };
  await addMessage(phone, 'assistant', r.leadMessage).catch(() => {});
  await setInboundState(phone, {
    mensagensDoAgente: 1, turnos: 0, ultimaRespostaEm: new Date().toISOString(),
    etapa: r.linkEnviado ? 'link_enviado' : 'acolhimento',
    linkEnviado: r.linkEnviado === true,
  });

  // Paciente ou cliente não vira card de captação: sujaria a pipeline.
  if (!clienteTable) {
    garantirLeadCaptacaoNoHub({ leadData: camposParaOHub({ nome: null, phone, origem, qualificacao: {}, score: 0, tier: 'warm' }), phone })
      .catch(err => console.warn(`[ruptura] card não criado no Hub para ${phone}: ${err.message}`));
  }
  registrarEtapa({ phone, tipo: 'conversa_iniciada', source: `inbound_${origem}` });
  notifyInboundNova({ phone, origem, ctwa }).catch(() => {});

  // A primeira não deveria ser handoff; se o código forçou (prometeu a
  // equipe), a promessa é cumprida.
  if (r.handoff) {
    await executarHandoff({
      phone, nome: null, origem, textoDaLead: mensagemOriginal,
      campos: camposParaOHub({ nome: null, phone, origem, qualificacao: {}, score: null, tier: 'warm' }),
      r: { ...r, score: null, tier: 'warm', qualificacao: {}, disponibilidade: {},
        sdrBriefing: [rotuloRuptura(perfil, vinculoHub), r.sdrBriefing].filter(Boolean).join('\n') },
    });
  }

  console.log(`✅ [ruptura] conversa aberta com ${phone} (perfil ${perfil}${clienteTable ? `, vínculo ${vinculoHub}` : ''})`);
  return { ok: true, modo: MODO_RUPTURA, perfil, mensagemEnviada: r.leadMessage };
}

async function conduzirRuptura({ phone, mensagem, history = [], estado = {}, leadData = {}, turnos }) {
  const origem = estado.origem || ORIGEM_RUPTURA;
  const perfil = estado.perfil || 'geral';
  const vinculoHub = estado.vinculoHub || null;
  const nomeAtual = leadData.nome || estado.nome || null;
  if (turnos === 1) registrarEtapa({ phone, tipo: 'primeira_resposta', source: `inbound_${origem}` });

  const r = await depRuptura.gerarResposta({
    historico: history,
    mensagem,
    nome: nomeAtual || '',
    perfil,
    mensagensDoAgente: estado.mensagensDoAgente || 0,
    linkEnviado: estado.linkEnviado === true,
    assumida: estado.assumida === true,
    clienteTable: !!vinculoHub,
  });
  await addMessage(phone, 'user', mensagem).catch(() => {});

  const nome = r.nome || nomeAtual || null;
  await setInboundState(phone, {
    etapa: r.etapa,
    linkEnviado: r.linkEnviado === true,
    mensagensDoAgente: (estado.mensagensDoAgente || 0) + (r.leadMessage ? 1 : 0),
    ultimaRespostaEm: r.leadMessage ? new Date().toISOString() : (estado.ultimaRespostaEm || null),
    ...(r.nome && !nomeAtual ? { nome: r.nome } : {}),
  });

  const campos = camposParaOHub({ nome, phone, origem, qualificacao: {}, score: null, tier: 'warm' });
  if (r.nome && !nomeAtual && !vinculoHub) {
    garantirLeadCaptacaoNoHub({ leadData: campos, phone })
      .catch(err => console.warn(`[ruptura] card não atualizado para ${phone}: ${err.message}`));
  }

  if (r.redflag) {
    if (r.leadMessage) {
      await sendInboundMessage(phone, r.leadMessage).catch(() => {});
      await addMessage(phone, 'assistant', r.leadMessage).catch(() => {});
    }
    await setHandedOff(phone);
    await notifyInbound({
      nome, phone, origem, motivo: 'pediu_humano', textoDaLead: mensagem,
      briefing: `🔴 SINAL DE SOFRIMENTO — atender com prioridade.\n${r.redflagMotivo || ''}`,
    }).catch(() => {});
    console.log(`🚨 [ruptura] red flag em ${phone}`);
    return r;
  }

  if (!r.ok) {
    await setHandedOff(phone);
    await notifyInbound({
      nome, phone, origem, motivo: 'erro_tecnico', textoDaLead: mensagem,
      briefing: `${rotuloRuptura(perfil, vinculoHub)} O agente não conseguiu gerar resposta válida. Ela está esperando.`,
    }).catch(() => {});
    return r;
  }

  if (r.leadMessage) {
    const envio = await enviarComGuarda(phone, r.leadMessage, { nome, origem });
    if (!envio.enviado) return { ...r, barradoPelaGuarda: true };
    await addMessage(phone, 'assistant', r.leadMessage).catch(() => {});
  }

  if (r.handoff) {
    await executarHandoff({
      phone, nome, origem, textoDaLead: mensagem, campos,
      r: {
        ...r, score: null, tier: 'warm', qualificacao: {}, disponibilidade: {},
        sdrBriefing: [rotuloRuptura(perfil, vinculoHub), r.sdrBriefing].filter(Boolean).join('\n'),
      },
    });
    return r;
  }

  if (r.etapa === 'encerrada') {
    await deactivateLead(phone).catch(() => {});
    registrarEtapa({ phone, tipo: 'desqualificada', source: `inbound_${origem}`, nome, motivo: 'nao_quis_ruptura' });
    console.log(`[ruptura] ${phone} encerrou a conversa`);
  }

  console.log(`[ruptura] ${phone} → etapa ${r.etapa} · link ${r.linkEnviado ? 'enviado' : 'não enviado'}${r.linkAnexado ? ' (anexado pelo código)' : ''}${r.casoCritico ? ` · caso crítico ${r.casoCritico}` : ''}`);
  return r;
}
