// Modo ruptura: o agente do inbound tirando dúvidas e vendendo A RUPTURA
// (turma de 8 semanas ao vivo com a Evelyn, dez/2026), para quem tocou em
// "Falar com a equipe" nos modelos de WhatsApp da Ruptura.
//
// Caminho da lead: o disparo sai pelo número oficial (Hub, Reativação); o
// botão abre evelynliu.com.br/ruptura/falar?p=<perfil> (aquisicao-table), que
// redireciona para este número (5511963934151) com a frase pronta. A frase
// diz o perfil:
//   pr:    "Comprei o Protocolo Raiz e quero saber mais sobre A Ruptura."
//          (tem o código JACOMECEI, R$ 297)
//   valor: "Quero saber mais sobre A Ruptura e as formas de pagamento."
//          (disse na pesquisa que o valor do acompanhamento pesou)
//   geral: "Quero saber mais sobre A Ruptura."
// CONTRATO com aquisicao-table/src/ruptura.js (FRASES_RUPTURA): mudou lá,
// muda aqui. O teste deste lado usa as mesmas três frases.
//
// A compra acontece na página (checkout da Cakto): o agente não recebe
// pagamento nem comprovante. Quando ela diz que comprou, ou quando a dúvida é
// de pagamento que a página não resolve, a conversa vai para a Karina.
//
// Garantido em CÓDIGO (prompt não é mecanismo de segurança, lição de
// 14/10/2026): só o link da página, só os valores da oferta, o código e os
// R$ 297 só para quem fez o Protocolo Raiz, nenhuma promessa de corpo e
// nenhuma orientação de remédio. A mensagem que fura uma trava não sai.

import { humanizarPontuacao } from '../ai/replyResult.js';

export const MODO_RUPTURA = 'ruptura';
export const ORIGEM_RUPTURA = 'ruptura';
export const PERFIS_RUPTURA = ['pr', 'valor', 'geral'];

const PAGINA = 'https://www.evelynliu.com.br/ruptura';
const UTM = 'utm_source=whatsapp&utm_medium=agente&utm_campaign=ruptura';
export const LINKS_RUPTURA = Object.freeze({
  pr: `${PAGINA}?cupom=JACOMECEI&${UTM}`,
  valor: `${PAGINA}?${UTM}&utm_content=valor`,
  geral: `${PAGINA}?${UTM}`,
});
export const CUPOM_PR = 'JACOMECEI';

// Valores que podem aparecer numa mensagem. 297 e 30,76 (o código) só para
// quem fez o Protocolo Raiz; o resto vale para todas. Fonte: a página
// /ruptura do aquisicao-table (dez/2026).
const VALORES_BASE = [397, 41.09, 497];
const VALORES_PR = [297, 30.76];
export function valoresPermitidos(perfil) {
  return perfil === 'pr' ? [...VALORES_BASE, ...VALORES_PR] : VALORES_BASE;
}

export function linkRuptura(perfil) {
  return LINKS_RUPTURA[perfil] || LINKS_RUPTURA.geral;
}

// Motivos de handoff, com o rótulo que a Karina lê (src/zapi/sender.js).
export const MOTIVO_COMPROU_RUPTURA = 'comprou_ruptura';
const ETAPAS = ['acolhimento', 'oferta', 'link_enviado', 'comprou', 'encerrada'];
const MOTIVOS = [MOTIVO_COMPROU_RUPTURA, 'pagamento_ruptura', 'quer_acompanhamento', 'fora_do_roteiro', 'pediu_humano', 'ja_paciente'];

export const RESPOSTA_SEGURA = 'Essa eu prefiro confirmar com a equipe pra não te passar nada errado. '
  + 'A Karina, da equipe da Evelyn, vai falar com você por aqui de outro número, tá?';

// ─── Perfil pela frase ─────────────────────────────────────────────────────

/** Recebe o texto JÁ normalizado (entry.js normalizarTexto). */
export function perfilDaFrase(norm = '') {
  if (norm.includes('protocolo raiz')) return 'pr';
  if (norm.includes('pagamento') || norm.includes('pagar')) return 'valor';
  return 'geral';
}

// ─── Travas ────────────────────────────────────────────────────────────────

const RE_URL = /\b(?:https?:\/\/|www\.)[^\s<>"']+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|br|io|app|link|me|net|org)(?:\/[^\s<>"']*)?/gi;
const RE_VALOR = /R\$\s*([\d.]+(?:,\d{1,2})?)/gi;
// Promessa de corpo e as palavras que a marca não usa (CLAUDE.md do negócio).
const RE_PROMESSA = /\b\d+\s*(?:kg|quilos?)\b|\bemagrec|\bperder\s+peso\b|\bperda\s+de\s+peso\b|\bgarantid[oa]\b|\bpara\s+sempre\b|\bcompuls|\btranstorno\b|\bcalorias?\b|\bIMC\b/i;
// Orientação de remédio (a caneta é tema da aula extra, mas dose é do médico).
const RE_REMEDIO = /\b\d+(?:[.,]\d+)?\s*mg\b|\b(?:aumentar|diminuir|reduzir|ajustar|parar|suspender|tirar)\s+(?:a\s+|sua\s+)?(?:dose|caneta|medica[cç][aã]o|rem[eé]dio)\b/i;
const RE_PROMETEU_EQUIPE = /\b(?:confirmar|verificar|checar|ver)\s+(?:isso\s+|aqui\s+)?com\s+a\s+equipe\b|\bvou\s+(?:chamar|pedir\s+(?:pra|para))\s+(?:a\s+)?(?:equipe|karina|algu[eé]m)\b|\ba\s+karina\s+vai\s+(?:te\s+)?(?:falar|explicar|responder|tirar|chamar)/i;

function urlLimpa(u) {
  return String(u).replace(/[).,!?;:]+$/, '').replace(/^www\./i, 'https://www.');
}

/** O que a mensagem tem de errado, ou null. Exportada para teste. */
export function violacaoRuptura(texto = '', perfil = 'geral') {
  const t = String(texto || '');
  const permitidos = new Set([PAGINA, linkRuptura(perfil)]);
  for (const m of t.matchAll(RE_URL)) {
    if (!permitidos.has(urlLimpa(m[0]))) return 'link_desconhecido';
  }
  const valores = valoresPermitidos(perfil);
  for (const m of t.matchAll(RE_VALOR)) {
    const n = Number(m[1].replace(/\./g, '').replace(',', '.'));
    if (!valores.some(v => Math.abs(v - n) < 0.001)) return 'valor_inventado';
  }
  if (perfil !== 'pr' && t.toUpperCase().includes(CUPOM_PR)) return 'cupom_indevido';
  if (RE_PROMESSA.test(t)) return 'promessa_ou_termo_proibido';
  if (RE_REMEDIO.test(t)) return 'orientou_remedio';
  return null;
}

export function contemLinkRuptura(texto = '') {
  return String(texto || '').includes(PAGINA);
}

// ─── Normalização da resposta do modelo ────────────────────────────────────

/**
 * Valida a saída do modelo e aplica as travas. Exportada para teste, sem LLM.
 * `anterior`: { perfil, linkEnviado } do estado da conversa.
 */
export function normalizarRespostaRuptura(bruto, anterior = {}) {
  const perfil = PERFIS_RUPTURA.includes(anterior.perfil) ? anterior.perfil : 'geral';
  let p;
  try {
    p = JSON.parse(String(bruto || '').replace(/```json|```/gi, '').trim());
    if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('formato');
  } catch {
    console.error('[ruptura] IA não devolveu JSON válido:', String(bruto || '').slice(0, 200));
    return {
      ok: false, leadMessage: '', nome: '', etapa: 'acolhimento',
      handoff: true, handoffMotivo: 'erro_tecnico', redflag: false, redflagMotivo: '',
      sdrBriefing: '', linkEnviado: anterior.linkEnviado === true, violacao: null,
    };
  }

  let leadMessage = typeof p.leadMessage === 'string' ? humanizarPontuacao(p.leadMessage.trim()) : '';
  let etapa = ETAPAS.includes(p.etapa) ? p.etapa : 'oferta';
  const motivoBruto = typeof p.handoffMotivo === 'string' ? p.handoffMotivo.trim() : '';
  let handoff = p.handoff === true || etapa === 'comprou';
  let handoffMotivo = handoff ? (MOTIVOS.includes(motivoBruto) ? motivoBruto : 'fora_do_roteiro') : '';
  let sdrBriefing = typeof p.sdrBriefing === 'string' ? p.sdrBriefing.trim() : '';

  // `etapa: 'comprou'` é a compra, com ou sem a flag do modelo.
  if (etapa === 'comprou') handoffMotivo = MOTIVO_COMPROU_RUPTURA;

  const violacao = leadMessage ? violacaoRuptura(leadMessage, perfil) : null;
  if (violacao) {
    console.warn(`[ruptura] mensagem barrada (${violacao}): "${leadMessage.slice(0, 160)}"`);
    sdrBriefing = [`O agente travou a própria resposta (${violacao}) e passou a conversa para você.`, sdrBriefing]
      .filter(Boolean).join('\n');
    leadMessage = RESPOSTA_SEGURA;
    handoff = true;
    if (handoffMotivo !== MOTIVO_COMPROU_RUPTURA) handoffMotivo = 'fora_do_roteiro';
  }

  if (!handoff && leadMessage && RE_PROMETEU_EQUIPE.test(leadMessage)) {
    console.warn(`[ruptura] prometeu a equipe sem handoff, forçando: "${leadMessage.slice(0, 120)}"`);
    handoff = true;
    handoffMotivo = 'fora_do_roteiro';
    sdrBriefing = ['O agente disse que ia confirmar com a equipe: ela fez uma pergunta que ele não sabe responder.', sdrBriefing]
      .filter(Boolean).join('\n');
  }

  const linkEnviado = anterior.linkEnviado === true || contemLinkRuptura(leadMessage);
  if (!handoff && contemLinkRuptura(leadMessage) && etapa !== 'encerrada') etapa = 'link_enviado';

  return {
    ok: true,
    leadMessage,
    nome: typeof p.nome === 'string' ? p.nome.trim().split(/\s+/)[0] : '',
    etapa,
    handoff,
    handoffMotivo,
    redflag: p.redflag === true,
    redflagMotivo: typeof p.redflagMotivo === 'string' ? p.redflagMotivo.trim() : '',
    sdrBriefing,
    linkEnviado,
    violacao,
  };
}

// ─── Contexto e instruções para o modelo ───────────────────────────────────

const PERFIL_TEXTO = {
  pr: `Ela COMPROU O PROTOCOLO RAIZ. Para ela vale o código ${CUPOM_PR}: a turma sai por R$ 297 ou 12x de R$ 30,76, e o link dela já leva o código aplicado. Use o link: ${LINKS_RUPTURA.pr}`,
  valor: `Ela fez a PRÉ-CONSULTA e contou na pesquisa que o valor do acompanhamento pesou. Ela quer saber das formas de pagamento: Pix ou cartão em até 12x de R$ 41,09 (R$ 397 à vista até 22/12). Seja direta e respeitosa com o dinheiro dela. Use o link: ${LINKS_RUPTURA.valor}`,
  geral: `Ela já passou pela Table (pré-consulta ou quiz) e recebeu o convite da Evelyn. Use o link: ${LINKS_RUPTURA.geral}`,
};

/** Estado apurado pelo sistema, a cada mensagem. Exportada para teste. */
export function contextoRuptura({ nome = '', perfil = 'geral', mensagensDoAgente = 0, linkEnviado = false, assumida = false } = {}) {
  return [
    'ESTADO DESTA CONVERSA (apurado pelo sistema, não pelo modelo):',
    nome ? `Nome: ${nome}` : 'Nome: ainda não informado',
    `Perfil: ${PERFIL_TEXTO[perfil] || PERFIL_TEXTO.geral}`,
    `Mensagens que você já enviou: ${mensagensDoAgente}`,
    linkEnviado
      ? 'O LINK JÁ FOI ENVIADO nesta conversa. Não mande de novo, a não ser que ela peça.'
      : 'O link ainda NÃO foi enviado.',
    assumida
      ? 'ATENÇÃO: esta conversa foi iniciada por uma PESSOA da equipe. NÃO se apresente de novo; continue de onde ela parou.'
      : '',
  ].filter(Boolean).join('\n');
}

/** Instrução da primeira mensagem. Exportada para teste. */
export function instrucaoPrimeiraRuptura({ mensagemDela = '', perfil = 'geral' } = {}) {
  return `Uma pessoa recebeu o convite da Evelyn para A Ruptura no WhatsApp, tocou em "Falar com a equipe" e mandou esta primeira mensagem:

"${String(mensagemDela).slice(0, 600)}"

${contextoRuptura({ perfil })}

Esta é a PRIMEIRA MENSAGEM, seguindo a seção PRIMEIRA MENSAGEM do prompt. Máximo 6 linhas curtas, em dois blocos. Responda no formato JSON definido, com handoff false.`;
}
