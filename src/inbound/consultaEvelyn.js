// Modo consulta_evelyn: o agente do inbound vendendo a PRIMEIRA CONSULTA COM A
// EVELYN LIU (R$ 600), para quem veio da página /consulta-evelyn do
// aquisicao-table (dez/2026).
//
// Não é agente novo: é um modo da conversa de inbound. A lead chega pelo mesmo
// número (5511963934151), com a frase própria da página (origem `evelyn`,
// entry.js), e daí em diante o handler usa este prompt e estas travas em vez
// da qualificação para a pré-consulta.
//
// Regras do Felipe que mandam aqui:
//   - a Evelyn NÃO faz pré-consulta: a pessoa paga antes. O agente nunca
//     oferece pré-consulta e nunca agenda sem pagamento;
//   - R$ 600, abatidos se ela seguir para um acompanhamento maior;
//   - depois da venda, handoff para a Karina com o motivo
//     "venda realizada primeira consulta Evelyn Liu";
//   - não sabe responder, handoff.
//
// O que é garantido em CÓDIGO e não no prompt (mesma lição de 14/10/2026 do
// inbound: prompt não é mecanismo de segurança): link, valor, pré-consulta,
// agenda e o motivo da venda. A mensagem que fura uma dessas travas não sai;
// vira handoff com uma resposta segura.

import { humanizarPontuacao } from '../ai/replyResult.js';

export const MODO_CONSULTA_EVELYN = 'consulta_evelyn';
export const ORIGEM_CONSULTA_EVELYN = 'evelyn';

export const CONSULTA_EVELYN = {
  valor: 600,
  valorTexto: 'R$ 600',
  checkout: 'https://checkout.infinitepay.io/tableclinic/m6aWHyDZSU',
};

// Motivo da venda: o código que viaja para o Hub (inbound_eventos.handoff_motivo,
// VARCHAR(40)) e o rótulo que a Karina lê no aviso, com as palavras do Felipe.
export const MOTIVO_VENDA_EVELYN = 'venda_primeira_consulta_evelyn';
export const ROTULO_VENDA_EVELYN = 'venda realizada primeira consulta Evelyn Liu';

const ETAPAS = ['acolhimento', 'oferta', 'link_enviado', 'pago', 'encerrada'];
// Motivos que o modelo pode pedir. Qualquer outro vira fora_do_roteiro: se ele
// inventou um motivo, ele não sabia o que fazer, e "não sabe, handoff".
const MOTIVOS = [MOTIVO_VENDA_EVELYN, 'quer_outra_opcao', 'fora_do_roteiro', 'pediu_humano', 'ja_paciente'];

// Mensagem que sai no lugar de uma resposta que furou uma trava. Não promete
// prazo (pode ser madrugada) e não repete o que o modelo errou.
export const RESPOSTA_SEGURA = 'Essa eu prefiro confirmar com a equipe pra não te passar nada errado. '
  + 'A Karina, que cuida da agenda da Evelyn, vai falar com você por aqui de outro número, tá?';

// Comprovante (foto ou PDF depois do link): não passa pela LLM. Conferir
// pagamento é trabalho humano, e foto de corpo ou exame o agente não comenta.
export const RESPOSTA_COMPROVANTE = 'Recebi, obrigada! A Karina, que cuida da agenda da Evelyn, '
  + 'confere aqui e te chama de outro número pra marcar o dia e o horário da sua consulta. '
  + 'Fica de olho que a mensagem dela vem de um número diferente deste, tá?';

// ─── Travas ────────────────────────────────────────────────────────────────

const RE_URL = /\b(?:https?:\/\/|www\.)[^\s<>"']+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|br|io|app|link|me|net|org)(?:\/[^\s<>"']*)?/gi;
const RE_VALOR = /R\$\s*([\d.]+(?:,\d{1,2})?)/gi;
const RE_PRE_CONSULTA = /pr[eé][\s-]?consulta/i;
// Frase que NEGA a pré-consulta ("a Evelyn não faz pré-consulta") é a resposta
// certa quando ela pergunta; só oferecer é proibido.
const RE_NEGA_PRE = /\bn[aã]o\s+(?:faz|fazemos|tem|temos|existe|oferece|oferecemos|trabalha|h[aá])\b/i;
// O agente disse que vai passar para a equipe, mas não marcou o handoff (visto
// no teste com o modelo real em 09/12/2026: "prefiro confirmar com a equipe"
// e seguiu vendendo). Promessa de equipe sem handoff deixa a lead esperando
// alguém que nunca é avisado.
// O preço vem na conversa, depois de gerar valor (a página não mostra). Saber
// se ele já foi dito orienta o modelo e garante que o link nunca chegue sem o
// valor do lado.
const RE_PRECO = /R\$\s*600\b|\b600\s*reais\b|\bseiscentos\b/i;
export function mencionaPreco(texto = '') { return RE_PRECO.test(String(texto || '')); }
export const LEMBRETE_PRECO = 'A primeira consulta com a Evelyn é R$ 600, pagos antes pra garantir o horário, e esse valor é abatido se você seguir pro acompanhamento com ela.';

const RE_PROMETEU_EQUIPE = /\b(?:confirmar|verificar|checar|ver)\s+(?:isso\s+|aqui\s+)?com\s+a\s+equipe\b|\bvou\s+(?:chamar|pedir\s+(?:pra|para))\s+(?:a\s+)?(?:equipe|karina|algu[eé]m)\b|\ba\s+karina\s+vai\s+(?:te\s+)?(?:falar|explicar|responder|tirar)/i;
const RE_AGENDOU = /\b(?:agendei|agendad[ao]s?|marquei|marcad[ao]s?\s+(?:para|pra)|fica\s+marcad[ao]|est[aá]\s+marcad[ao]|confirmad[ao]\s+(?:para|pra)|reservei|reservad[ao])\b/i;

function urlLimpa(u) {
  return String(u).replace(/[).,!?;:]+$/, '').replace(/^www\./i, 'https://www.');
}

/** O que a mensagem tem de errado, ou null. Exportada para teste. */
export function violacaoConsultaEvelyn(texto = '') {
  const t = String(texto || '');
  for (const m of t.matchAll(RE_URL)) {
    const u = urlLimpa(m[0]);
    if (u !== CONSULTA_EVELYN.checkout) return 'link_desconhecido';
  }
  for (const m of t.matchAll(RE_VALOR)) {
    const n = Number(m[1].replace(/\./g, '').replace(',', '.'));
    if (n !== CONSULTA_EVELYN.valor) return 'valor_inventado';
  }
  if (RE_PRE_CONSULTA.test(t) && !RE_NEGA_PRE.test(t)) return 'ofereceu_pre_consulta';
  if (RE_AGENDOU.test(t)) return 'agendou_sem_pagamento';
  return null;
}

export function contemCheckout(texto = '') {
  return String(texto || '').includes(CONSULTA_EVELYN.checkout);
}

/**
 * Foto ou documento no meio da conversa da Evelyn, depois que o link foi
 * enviado: é o comprovante. Antes do link não é (pode ser foto de corpo,
 * exame), e segue o caminho de sempre: repasse para uma pessoa.
 */
export function ehComprovanteConsultaEvelyn(body = {}, estado = {}) {
  if (estado?.modo !== MODO_CONSULTA_EVELYN || estado?.linkEnviado !== true) return false;
  return !!(body.image || body.document || body.imageMessage || body.documentMessage);
}

// ─── Normalização da resposta do modelo ────────────────────────────────────

/**
 * Valida a saída do modelo e aplica as travas. Exportada para teste, sem LLM.
 * `anterior`: { linkEnviado, precoApresentado } do estado da conversa.
 */
export function normalizarRespostaConsultaEvelyn(bruto, anterior = {}) {
  let p;
  try {
    p = JSON.parse(String(bruto || '').replace(/```json|```/gi, '').trim());
    if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('formato');
  } catch {
    console.error('[consulta-evelyn] IA não devolveu JSON válido:', String(bruto || '').slice(0, 200));
    return {
      ok: false, leadMessage: '', nome: '', etapa: 'acolhimento',
      handoff: true, handoffMotivo: 'erro_tecnico', redflag: false, redflagMotivo: '',
      sdrBriefing: '', linkEnviado: anterior.linkEnviado === true,
      precoApresentado: anterior.precoApresentado === true, violacao: null,
    };
  }

  // Travessão e marcador de lista saem no código: o prompt pede, mas pedir não
  // segura formatação (ver humanizarPontuacao).
  let leadMessage = typeof p.leadMessage === 'string' ? humanizarPontuacao(p.leadMessage.trim()) : '';
  let etapa = ETAPAS.includes(p.etapa) ? p.etapa : 'oferta';
  const motivoBruto = typeof p.handoffMotivo === 'string' ? p.handoffMotivo.trim() : '';
  let handoff = p.handoff === true || etapa === 'pago';
  let handoffMotivo = handoff ? (MOTIVOS.includes(motivoBruto) ? motivoBruto : 'fora_do_roteiro') : '';
  let sdrBriefing = typeof p.sdrBriefing === 'string' ? p.sdrBriefing.trim() : '';

  // `etapa: 'pago'` é venda, com ou sem o booleano e o motivo do modelo (a
  // mesma armadilha do "pronta" do inbound: a etapa ele marca, a flag não).
  if (etapa === 'pago') handoffMotivo = MOTIVO_VENDA_EVELYN;

  // Venda só depois do link. Sem link nesta conversa, "já paguei" é outra
  // coisa (outro produto, outro canal, engano): uma pessoa confere.
  if (handoffMotivo === MOTIVO_VENDA_EVELYN && anterior.linkEnviado !== true) {
    handoffMotivo = 'fora_do_roteiro';
    etapa = 'oferta';
    sdrBriefing = ['Diz que pagou, mas o link da consulta não foi enviado nesta conversa. Conferir.', sdrBriefing]
      .filter(Boolean).join('\n');
  }

  // Travas na mensagem. Furou, a mensagem não sai: vai a resposta segura e a
  // conversa passa para a Karina.
  const violacao = leadMessage ? violacaoConsultaEvelyn(leadMessage) : null;
  if (violacao) {
    console.warn(`[consulta-evelyn] mensagem barrada (${violacao}): "${leadMessage.slice(0, 160)}"`);
    sdrBriefing = [`O agente travou a própria resposta (${violacao}) e passou a conversa para você.`, sdrBriefing]
      .filter(Boolean).join('\n');
    leadMessage = RESPOSTA_SEGURA;
    handoff = true;
    // Uma venda real não deixa de ser venda porque a despedida saiu torta.
    if (handoffMotivo !== MOTIVO_VENDA_EVELYN) handoffMotivo = 'fora_do_roteiro';
  }

  if (!handoff && leadMessage && RE_PROMETEU_EQUIPE.test(leadMessage)) {
    console.warn(`[consulta-evelyn] prometeu a equipe sem handoff, forçando: "${leadMessage.slice(0, 120)}"`);
    handoff = true;
    handoffMotivo = 'fora_do_roteiro';
    sdrBriefing = ['O agente disse que ia confirmar com a equipe: ela fez uma pergunta que ele não sabe responder.', sdrBriefing]
      .filter(Boolean).join('\n');
  }

  if (contemCheckout(leadMessage) && anterior.precoApresentado !== true && !mencionaPreco(leadMessage)) {
    console.warn('[consulta-evelyn] link sem o valor dito antes: valor acrescentado');
    leadMessage = `${leadMessage}\n\n${LEMBRETE_PRECO}`;
  }
  const precoApresentado = anterior.precoApresentado === true || mencionaPreco(leadMessage);
  const linkEnviado = anterior.linkEnviado === true || contemCheckout(leadMessage);
  if (!handoff && contemCheckout(leadMessage) && etapa !== 'encerrada') etapa = 'link_enviado';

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
    precoApresentado,
    violacao,
  };
}

// ─── Contexto e instruções para o modelo ───────────────────────────────────

/** Estado apurado pelo sistema, a cada mensagem. Exportada para teste. */
export function contextoConsultaEvelyn({
  nome = '', respostasPagina = '', mensagensDoAgente = 0, linkEnviado = false, precoApresentado = false, assumida = false,
} = {}) {
  return [
    'ESTADO DESTA CONVERSA (apurado pelo sistema, não pelo modelo):',
    nome ? `Nome: ${nome}` : 'Nome: ainda não informado',
    `Mensagens que você já enviou: ${mensagensDoAgente}`,
    respostasPagina
      ? `O que ela respondeu na página antes de chegar aqui (não pergunte de novo):\n${respostasPagina}`
      : 'Ela não respondeu as perguntas da página.',
    precoApresentado
      ? 'O valor da consulta JÁ FOI DITO nesta conversa. Não repita a oferta inteira a cada mensagem.'
      : 'Você ainda NÃO disse o valor. Se ela respondeu a sua pergunta, esta é a SEGUNDA MENSAGEM: como é a consulta e o valor. Se ela perguntou o preço, diga agora, sem desviar.',
    linkEnviado
      ? 'O LINK DE PAGAMENTO JÁ FOI ENVIADO nesta conversa. Não mande de novo, a não ser que ela peça. Se ela disser que pagou, é a venda: siga a seção DEPOIS DO PAGAMENTO.'
      : 'O link de pagamento ainda NÃO foi enviado. Se ela disser que pagou, não é desta consulta: handoff com motivo fora_do_roteiro.',
    assumida
      ? 'ATENÇÃO: esta conversa foi iniciada por uma PESSOA da equipe. NÃO se apresente de novo; continue de onde ela parou.'
      : '',
  ].filter(Boolean).join('\n');
}

/** Instrução da primeira mensagem. Exportada para teste. */
export function instrucaoPrimeiraConsultaEvelyn({ mensagemDela = '', nome = '', temRespostas = false, resgate = false } = {}) {
  const abertura = resgate
    ? `Uma pessoa respondeu as perguntas da página da primeira consulta com a Evelyn e deixou o WhatsApp dela, mas a mensagem que a página montou NÃO chegou até nós. Você vai chamar primeiro. Estas são as respostas dela:

"${String(mensagemDela).slice(0, 1200)}"

Comece se apresentando em UMA frase como da equipe da Evelyn Liu, dizendo que recebeu as respostas que ela deixou na página. Sem cobrar e sem dizer que ela "não mandou".`
    : `Uma pessoa chegou pela página da primeira consulta com a Evelyn e mandou esta primeira mensagem:

"${String(mensagemDela).slice(0, 1200)}"`;

  const corpo = temRespostas
    ? `Ela já respondeu o que tentou e o que mais pesa${/com minhas palavras/i.test(mensagemDela) ? ', e contou com as palavras dela' : ''}. NÃO pergunte isso de novo.
Esta é a mensagem de ACOLHIMENTO E VALOR, seguindo a seção PRIMEIRA MENSAGEM:
1. Uma frase que mostra que você leu o que ela contou, sem recitar.
2. Uma ou duas frases ligando o que ela contou ao jeito da Evelyn olhar para isso: não pela comida nem por dieta, mas pelo que vem antes da primeira garfada. Se ela já tentou coisas, o que ela tentou olhava para o prato.
3. UMA pergunta aberta e leve para ela contar mais (há quanto tempo isso acontece, ou o que fez ela procurar a Evelyn agora).
NÃO fale de valor nem de pagamento, e não mande link: o preço vem na próxima mensagem, depois que ela responder.`
    : `Ela não respondeu as perguntas da página. Acolha em uma frase e faça UMA pergunta aberta sobre o que a trouxe até a Evelyn agora. Não fale de valor ainda.`;

  return `${abertura}

${nome ? `O nome dela é ${nome}. Use.` : 'Ela não disse o nome. Não pergunte agora.'}

${corpo}

Máximo 7 linhas curtas, em dois ou três blocos. Responda no formato JSON definido, com handoff false.`;
}

/**
 * Instrução da retomada (follow-up) depois do silêncio dela. Exportada para
 * teste. Ver src/inbound/followupEvelyn.js para quem recebe e quando.
 */
export function instrucaoFollowupConsultaEvelyn({ tipo = 'acolhimento', toque = 1, max = 1, nome = '', linkEnviado = false } = {}) {
  const ultimo = toque >= max;
  const porTipo = {
    acolhimento: 'Ela não respondeu a sua pergunta. Retome em UMA frase algo que ela contou, com as palavras dela, e faça UMA pergunta aberta e leve (pode ser diferente da anterior). Sem preço e sem link.',
    preco: ultimo
      ? 'Esta é a ÚLTIMA retomada: se ela não responder, você não escreve mais. Diga, com leveza, que entende se não for o momento e que, se fizer sentido, é só chamar que você manda o link pra ela garantir a consulta com a Evelyn. Sem pergunta, sem repetir o valor, sem link.'
      : 'Ela ouviu como é a consulta e o valor e não respondeu. Retome UMA coisa que ela contou, com as palavras dela, e pergunte de forma leve se ficou alguma dúvida ou se ela quer que você mande o link. Não repita a oferta inteira e não mande o link.',
    link: 'Ela recebeu o link e não respondeu. Pergunte, de forma leve, se ela conseguiu abrir o link, e diga que, se já tiver pago, é só avisar por aqui que a Karina chama de outro número pra marcar o dia e o horário. Não mande o link de novo.',
  };
  return `RETOMADA (FOLLOW-UP), toque ${toque} de ${max}. Ela não respondeu a sua última mensagem, e é você quem escreve agora.

${porTipo[tipo] || porTipo.acolhimento}

Regras desta mensagem:
- Curta: 1 a 3 linhas, um bloco só.
${nome ? `- Use o nome dela (${nome}).\n` : ''}- Não cobre resposta: nada de "você sumiu", "não me respondeu", "estou esperando".
- Sem urgência, sem "vagas acabando", sem desconto, sem condição especial.
- Nada de pré-consulta, nada de agendar.${linkEnviado ? '\n- O link já foi enviado: não mande de novo.' : ''}
- Não comece com "Oi" de novo como se fosse a primeira conversa.

Responda no formato JSON definido, com handoff false e a mesma etapa em que a conversa está.`;
}
