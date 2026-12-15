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
// pagamento nem comprovante. O agente conduz até o link e responde sozinho a
// dúvida normal (turma, preço, horário, gravação, garantia, parcelamento).
// Para a Karina só vai o caso crítico (regra do Felipe, 15/12/2026):
// reclamação de acesso a produto já comprado, problema de pagamento, cobrança
// ou estorno, pedido de falar com uma pessoa, assunto clínico ou de risco, e a
// compra da Ruptura (boas-vindas). Ver casoCriticoRuptura.
//
// O link vai em CÓDIGO (15/12/2026: uma conversa inteira passou na etapa
// "oferta" sem o link sair): passou da primeira mensagem, ou ela mostrou
// interesse, e o link ainda não foi, ele é anexado à resposta. Uma vez só.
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
export const MOTIVO_ACESSO_ANTERIOR = 'acesso_produto_anterior';
export const MOTIVO_PAGAMENTO = 'pagamento_ruptura';
export const MOTIVO_CLINICO = 'assunto_clinico';
export const MOTIVO_AGENDAMENTO = 'quer_agendar';
const MOTIVOS = [
  MOTIVO_COMPROU_RUPTURA, MOTIVO_PAGAMENTO, MOTIVO_ACESSO_ANTERIOR, MOTIVO_CLINICO, MOTIVO_AGENDAMENTO,
  'quer_acompanhamento', 'fora_do_roteiro', 'pediu_humano', 'ja_paciente',
];

/**
 * Mensagem que furou uma trava NÃO vira handoff (15/12/2026): era isso que
 * empurrava para a Karina dúvida que o agente responde. No lugar dela sai esta,
 * que só usa fatos fixos e leva para a página. Sem handoff.
 */
export function respostaSegura(perfil = 'geral', linkEnviado = false) {
  if (linkEnviado) {
    return 'Pra não te passar nenhuma informação errada, os detalhes da turma estão todos na página que te mandei. '
      + 'Se ficar alguma dúvida, me conta aqui que eu te respondo.';
  }
  return `Pra não te passar nenhuma informação errada, os detalhes da turma estão todos na página: ${linkRuptura(perfil)}\n\n`
    + 'Se ficar alguma dúvida, me conta aqui que eu te respondo.';
}
/** Compatibilidade: a resposta segura de quem ainda não recebeu o link. */
export const RESPOSTA_SEGURA = respostaSegura('geral', false);

// Caso crítico: a resposta que sai quando o CÓDIGO pega o caso e o modelo não
// passou a conversa. Fatos fixos, sem link e sem venda. No número do inbound a
// Karina chama de outro número; no número oficial ela responde por ali mesmo.
const KARINA_CHAMA = { inbound: 'Ela vai te chamar de outro número, tá?', oficial: 'Ela vai falar com você por aqui mesmo, tá?' };
export function respostaCritica(motivo, canal = 'inbound') {
  const chama = KARINA_CHAMA[canal] || KARINA_CHAMA.inbound;
  return {
    [MOTIVO_ACESSO_ANTERIOR]: `Entendi, e isso precisa ser resolvido direitinho. Vou passar agora pra Karina, da equipe da Evelyn, que cuida do que você já comprou. ${chama}`,
    [MOTIVO_PAGAMENTO]: `Entendi. Pagamento e cobrança é a Karina, da equipe da Evelyn, que resolve com você. ${chama}`,
    [MOTIVO_AGENDAMENTO]: `Claro! Quem cuida da agenda é a Karina, da equipe da Evelyn. ${chama}`,
    pediu_humano: `Claro! A Karina, da equipe da Evelyn, vai falar com você. ${chama}`,
    [MOTIVO_COMPROU_RUPTURA]: `Que bom ter você na turma! O acesso ao grupo e o livro chegam na tela e no e-mail da compra. A Karina, da equipe, vai confirmar que deu tudo certo. ${chama}`,
  }[motivo] || null;
}
export const RESPOSTAS_CRITICAS = Object.freeze({
  [MOTIVO_ACESSO_ANTERIOR]: respostaCritica(MOTIVO_ACESSO_ANTERIOR),
  [MOTIVO_PAGAMENTO]: respostaCritica(MOTIVO_PAGAMENTO),
  [MOTIVO_AGENDAMENTO]: respostaCritica(MOTIVO_AGENDAMENTO),
  pediu_humano: respostaCritica('pediu_humano'),
  [MOTIVO_COMPROU_RUPTURA]: respostaCritica(MOTIVO_COMPROU_RUPTURA),
});

// ─── Perfil pela frase ─────────────────────────────────────────────────────

/** Recebe o texto JÁ normalizado (entry.js normalizarTexto). */
export function perfilDaFrase(norm = '') {
  if (norm.includes('protocolo raiz')) return 'pr';
  if (norm.includes('pagamento') || norm.includes('pagar')) return 'valor';
  return 'geral';
}

// ─── Caso crítico e interesse, pela mensagem DELA ──────────────────────────
//
// Conservador de propósito: a frase de entrada do Protocolo Raiz já tem
// "Comprei", e "não recebi o link" é da Ruptura, não reclamação.

function semAcento(t = '') {
  return String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

const RE_JA_COMPROU = /\b(?:ja\s+)?(?:paguei|comprei|pago|adquiri|assinei)\b/;
const RE_NAO_RECEBEU = /\bnao\s+(?:consegui|consigo|recebi|chegou|chegaram|tive|tenho\s+acesso|liberou|liberaram|me\s+deram|me\s+chamaram|me\s+responderam)\b|\bfoi\s+prometid|\bprometeram\b|\bsem\s+acesso\b/;
const RE_AGENDAR_ANTERIOR = /\b(?:marcar|agendar|remarcar)\s+(?:a\s+|minha\s+|uma\s+|o\s+meu\s+|meu\s+)?(?:consulta|sessao|atendimento|horario)\b/;
const RE_PROBLEMA_PAGAMENTO = /\b(?:estorno|estornar|chargeback)\b|\bquero\s+(?:o\s+|meu\s+)?(?:reembolso|dinheiro\s+de\s+volta)\b|\bpedi\s+(?:o\s+)?reembolso\b|\bcobra(?:ram|do|da|nca)\s+(?:duas\s+vezes|em\s+dobro|errad|indevid|a\s+mais)|\bcobrança\s+(?:indevida|duplicada)|\bcartao\s+(?:foi\s+)?(?:recusado|negado|nao\s+passou)|\bpix\s+nao\s+(?:gerou|foi|caiu|passou)|\bnao\s+consigo\s+pagar\b|\bdeu\s+erro\s+(?:no|na)\s+(?:pagamento|pix|cartao|compra)/;
const RE_PEDIU_HUMANO = /\bfalar\s+com\s+(?:uma\s+|um\s+|a\s+|o\s+|alguem\s+)?(?:pessoa|atendente|humano|humana|alguem|karina|responsavel|gente\s+de\s+verdade)\b|\b(?:voce|vc)\s+e\s+(?:um\s+)?robo\b.*\b(?:quero|prefiro)\b/;
// "Quero Reagendar" (botão de modelo antigo, 14/12/2026): agenda é da Karina.
const RE_REAGENDAR = /\b(?:reagendar|reagendamento|remarcar)\b/;
const RE_COMPROU_RUPTURA = /\b(?:acabei\s+de\s+|ja\s+)?(?:comprei|paguei|garanti|fiz)\s+(?:a\s+|minha\s+)?(?:ruptura|turma|vaga|inscricao|o\s+pix)\b|\bme\s+inscrevi\b|\bja\s+(?:entrei|estou)\s+na\s+turma\b/;

/**
 * O caso crítico que a mensagem DELA traz, ou null. Exportada para teste.
 * `acesso_produto_anterior`: já pagou outra coisa e não recebeu, ou quer
 * marcar a consulta/sessão do que já comprou (a sessão individual do
 * Protocolo Raiz, por exemplo; a Ruptura não tem agenda).
 */
export function casoCriticoRuptura(mensagem = '') {
  const t = semAcento(mensagem);
  if (!t.trim()) return null;
  if (RE_PROBLEMA_PAGAMENTO.test(t)) return MOTIVO_PAGAMENTO;
  const doQueJaTem = /\b(?:minha|meu|do\s+curso|do\s+protocolo|que\s+comprei|que\s+paguei|tenho\s+direito|direito\s+a)\b/.test(t);
  if ((RE_JA_COMPROU.test(t) && (RE_NAO_RECEBEU.test(t) || RE_AGENDAR_ANTERIOR.test(t)))
      || (RE_AGENDAR_ANTERIOR.test(t) && doQueJaTem)) return MOTIVO_ACESSO_ANTERIOR;
  if (RE_REAGENDAR.test(t)) return MOTIVO_AGENDAMENTO;
  if (RE_PEDIU_HUMANO.test(t)) return 'pediu_humano';
  if (RE_COMPROU_RUPTURA.test(t) && !t.includes('protocolo raiz') && !/\bnao\s+(?:comprei|paguei|fiz)\b|\bainda\s+nao\b/.test(t)) {
    return MOTIVO_COMPROU_RUPTURA;
  }
  return null;
}

const RE_INTERESSE = /\blink\b|\bquanto\s+(?:custa|e|fica|sai)\b|\bvalor\b|\bpreco\b|\bpag(?:o|ar|amento)\b|\bpix\b|\bcartao\b|\bparcel|\bvezes\b|\bcomo\s+(?:faco|faz|entro|compro|me\s+inscrevo|garanto|participo)\b|\b(?:quero|vou)\s+(?:entrar|participar|garantir|fazer|me\s+inscrever|sim)\b|\binscri|\bvaga\b|\bonde\s+(?:compro|pago|me\s+inscrevo)\b/;
const RE_SIM = /^\s*(?:sim|quero|pode|manda|claro|ok|okay|bora|aceito|isso|uhum|com\s+certeza|quero\s+sim|pode\s+mandar|manda\s+sim)\b/;

/** Ela mostrou interesse em entrar? Exportada para teste. */
export function mostrouInteresse(mensagem = '') {
  const t = semAcento(mensagem);
  return RE_INTERESSE.test(t) || RE_SIM.test(t);
}

/** A linha do link, no tom do perfil. */
export function linhaDoLink(perfil = 'geral') {
  if (perfil === 'pr') return `Aqui está o link da turma, já com o seu código aplicado: ${linkRuptura('pr')}`;
  if (perfil === 'valor') return `Aqui está o link da turma, lá você escolhe Pix ou cartão: ${linkRuptura('valor')}`;
  return `Aqui está o link da turma, com todos os detalhes: ${linkRuptura('geral')}`;
}

/**
 * Anexa o link à mensagem. Tira o último parágrafo se ele só pergunta se ela
 * quer o link ("Quer que eu mande o link?"), que ficaria sem sentido.
 */
export function anexarLink(texto = '', perfil = 'geral') {
  const blocos = String(texto || '').trim().split(/\n\s*\n/).map(b => b.trim()).filter(Boolean);
  const ultimo = blocos.at(-1) || '';
  if (blocos.length > 1 && /link/i.test(ultimo) && /\?\s*$/.test(ultimo)) blocos.pop();
  else if (blocos.length === 1 && /link/i.test(ultimo) && /\?\s*$/.test(ultimo)) {
    // Um bloco só: corta a última frase, se for a pergunta do link.
    const frases = ultimo.split(/(?<=[.!?])\s+/);
    if (frases.length > 1 && /link/i.test(frases.at(-1))) blocos[0] = frases.slice(0, -1).join(' ');
  }
  return [...blocos, linhaDoLink(perfil)].join('\n\n');
}

// ─── Travas ────────────────────────────────────────────────────────────────

const RE_URL = /\b(?:https?:\/\/|www\.)[^\s<>"']+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|br|io|app|link|me|net|org)(?:\/[^\s<>"']*)?/gi;
const RE_VALOR = /R\$\s*([\d.]+(?:,\d{1,2})?)/gi;
// Promessa de corpo e as palavras que a marca não usa (CLAUDE.md do negócio).
const RE_PROMESSA = /\b\d+\s*(?:kg|quilos?)\b|\bemagrec|\bperder\s+peso\b|\bperda\s+de\s+peso\b|\bgarantid[oa]\b|\bpara\s+sempre\b|\bcompuls|\btranstorno\b|\bcalorias?\b|\bIMC\b|\bTCA\b|\bkg\b|\bantes\s+e\s+depois\b|\bfome\s+emocional\b|\bgatilhos?\b|\bautossabotag/i;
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
 * `anterior`: { perfil, linkEnviado, mensagemDela, primeira } do estado.
 *   mensagemDela: o que ela acabou de escrever (caso crítico e interesse);
 *   primeira: é a primeira mensagem (nunca handoff, link só se ela pediu).
 */
export function normalizarRespostaRuptura(bruto, anterior = {}) {
  const perfil = PERFIS_RUPTURA.includes(anterior.perfil) ? anterior.perfil : 'geral';
  const jaTinhaLink = anterior.linkEnviado === true;
  const primeira = anterior.primeira === true;
  const canal = anterior.canal === 'oficial' ? 'oficial' : 'inbound';
  const mensagemDela = String(anterior.mensagemDela || '');
  let p;
  try {
    p = JSON.parse(String(bruto || '').replace(/```json|```/gi, '').trim());
    if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('formato');
  } catch {
    console.error('[ruptura] IA não devolveu JSON válido:', String(bruto || '').slice(0, 200));
    return {
      ok: false, leadMessage: '', nome: '', etapa: 'acolhimento',
      handoff: true, handoffMotivo: 'erro_tecnico', redflag: false, redflagMotivo: '',
      sdrBriefing: '', linkEnviado: jaTinhaLink, violacao: null, casoCritico: null,
    };
  }

  let leadMessage = typeof p.leadMessage === 'string' ? humanizarPontuacao(p.leadMessage.trim()) : '';
  let etapa = ETAPAS.includes(p.etapa) ? p.etapa : 'oferta';
  const motivoBruto = typeof p.handoffMotivo === 'string' ? p.handoffMotivo.trim() : '';
  let handoff = p.handoff === true || etapa === 'comprou';
  let handoffMotivo = handoff ? (MOTIVOS.includes(motivoBruto) ? motivoBruto : 'fora_do_roteiro') : '';
  let sdrBriefing = typeof p.sdrBriefing === 'string' ? p.sdrBriefing.trim() : '';
  const redflag = p.redflag === true;

  // `etapa: 'comprou'` é a compra, com ou sem a flag do modelo.
  if (etapa === 'comprou') handoffMotivo = MOTIVO_COMPROU_RUPTURA;

  // 1. Trava: a mensagem que fura não sai. Sai a resposta segura, que leva
  //    para a página, SEM handoff (a não ser que o caso seja crítico, abaixo).
  const violacao = leadMessage ? violacaoRuptura(leadMessage, perfil) : null;
  if (violacao) {
    console.warn(`[ruptura] mensagem barrada (${violacao}): "${leadMessage.slice(0, 160)}"`);
    leadMessage = respostaSegura(perfil, jaTinhaLink);
    if (handoff && handoffMotivo !== MOTIVO_COMPROU_RUPTURA) {
      handoff = false;
      handoffMotivo = '';
      sdrBriefing = '';
    }
    if (!handoff && !jaTinhaLink) etapa = 'link_enviado';
  }

  // 2. Caso crítico pela mensagem DELA: vai para a Karina, mesmo que o modelo
  //    tenha tentado vender. Se o modelo não passou, a resposta é a fixa.
  const casoCritico = (!primeira && !redflag) ? casoCriticoRuptura(mensagemDela) : null;
  if (casoCritico) {
    const modeloJaPassou = handoff && handoffMotivo === casoCritico;
    if (!modeloJaPassou) {
      console.warn(`[ruptura] caso crítico (${casoCritico}) pego pelo código`);
      leadMessage = respostaCritica(casoCritico, canal);
    }
    handoff = true;
    handoffMotivo = casoCritico;
    if (casoCritico === MOTIVO_COMPROU_RUPTURA) etapa = 'comprou';
    sdrBriefing = [
      `Mensagem dela: "${mensagemDela.slice(0, 300)}"`,
      sdrBriefing,
    ].filter(Boolean).join('\n');
  }

  // 3. Prometeu a equipe sem passar: honra a promessa.
  if (!handoff && leadMessage && RE_PROMETEU_EQUIPE.test(leadMessage)) {
    console.warn(`[ruptura] prometeu a equipe sem handoff, forçando: "${leadMessage.slice(0, 120)}"`);
    handoff = true;
    handoffMotivo = 'fora_do_roteiro';
    sdrBriefing = ['O agente disse que ia confirmar com a equipe: ela fez uma pergunta que ele não sabe responder.', sdrBriefing]
      .filter(Boolean).join('\n');
  }

  // 4. Link garantido: passou da primeira mensagem (etapa oferta) ou ela
  //    mostrou interesse, e o link ainda não foi. Uma vez só.
  const interesse = mostrouInteresse(mensagemDela);
  const querLink = primeira ? (interesse && /\blink\b/i.test(semAcento(mensagemDela))) : (etapa === 'oferta' || interesse);
  let linkAnexado = false;
  if (leadMessage && !handoff && !redflag && !jaTinhaLink && !contemLinkRuptura(leadMessage)
      && !['encerrada', 'comprou'].includes(etapa) && querLink) {
    leadMessage = anexarLink(leadMessage, perfil);
    linkAnexado = true;
  }

  const linkEnviado = jaTinhaLink || contemLinkRuptura(leadMessage);
  if (!handoff && contemLinkRuptura(leadMessage) && etapa !== 'encerrada') etapa = 'link_enviado';

  return {
    ok: true,
    leadMessage,
    nome: typeof p.nome === 'string' ? p.nome.trim().split(/\s+/)[0] : '',
    etapa,
    handoff,
    handoffMotivo,
    redflag,
    redflagMotivo: typeof p.redflagMotivo === 'string' ? p.redflagMotivo.trim() : '',
    sdrBriefing,
    linkEnviado,
    linkAnexado,
    violacao,
    casoCritico,
  };
}

// ─── Contexto e instruções para o modelo ───────────────────────────────────

const PERFIL_TEXTO = {
  pr: `Ela COMPROU O PROTOCOLO RAIZ. Para ela vale o código ${CUPOM_PR}: a turma sai por R$ 297 ou 12x de R$ 30,76, e o link dela já leva o código aplicado. Use o link: ${LINKS_RUPTURA.pr}`,
  valor: `Ela fez a PRÉ-CONSULTA e contou na pesquisa que o valor do acompanhamento pesou. Ela quer saber das formas de pagamento: Pix ou cartão em até 12x de R$ 41,09 (R$ 397 à vista até 22/12). Seja direta e respeitosa com o dinheiro dela. Use o link: ${LINKS_RUPTURA.valor}`,
  geral: `Ela já passou pela Table (pré-consulta ou quiz) e recebeu o convite da Evelyn. Use o link: ${LINKS_RUPTURA.geral}`,
};

/** Estado apurado pelo sistema, a cada mensagem. Exportada para teste. */
export function contextoRuptura({ nome = '', perfil = 'geral', mensagensDoAgente = 0, linkEnviado = false, assumida = false, clienteTable = false } = {}) {
  return [
    'ESTADO DESTA CONVERSA (apurado pelo sistema, não pelo modelo):',
    nome ? `Nome: ${nome}` : 'Nome: ainda não informado',
    `Perfil: ${PERFIL_TEXTO[perfil] || PERFIL_TEXTO.geral}`,
    `Mensagens que você já enviou: ${mensagensDoAgente}`,
    linkEnviado
      ? 'O LINK JÁ FOI ENVIADO nesta conversa. Não mande de novo, a não ser que ela peça.'
      : 'O link ainda NÃO foi enviado.',
    clienteTable
      ? 'Ela JÁ É OU JÁ FOI CLIENTE da Table. Atenda a Ruptura igual a qualquer convidada. NUNCA comente o acompanhamento, consultas, saúde ou situação dela na Table: você não sabe nada disso. Se ela perguntar do acompanhamento dela, é assunto_clinico.'
      : '',
    assumida
      ? 'ATENÇÃO: esta conversa foi iniciada por uma PESSOA da equipe. NÃO se apresente de novo; continue de onde ela parou.'
      : '',
  ].filter(Boolean).join('\n');
}

/** Instrução da primeira mensagem. Exportada para teste. */
export function instrucaoPrimeiraRuptura({ mensagemDela = '', perfil = 'geral', clienteTable = false } = {}) {
  return `Uma pessoa recebeu o convite da Evelyn para A Ruptura no WhatsApp, tocou em "Falar com a equipe" e mandou esta primeira mensagem:

"${String(mensagemDela).slice(0, 600)}"

${contextoRuptura({ perfil, clienteTable })}

Esta é a PRIMEIRA MENSAGEM, seguindo a seção PRIMEIRA MENSAGEM do prompt. Máximo 6 linhas curtas, em dois blocos. Responda no formato JSON definido, com handoff false.`;
}
