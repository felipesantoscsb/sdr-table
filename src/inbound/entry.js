// Porta de entrada do WhatsApp inbound (anúncio e story).
//
// O problema: a instância Z-API da satisfação tem UM webhook de entrada só, e
// ela já manda pesquisa de satisfação e lembrete do formulário do PR, as duas
// dizendo "é só responder por aqui". Então chega resposta de pesquisa no mesmo
// lugar que chega lead nova de anúncio, e confundir as duas seria o pior
// resultado possível: paciente respondendo pesquisa vira lead de captação.
//
// A separação é feita pelo texto pré-preenchido do link (wa.me/...?text=...),
// o mesmo mecanismo da FRASE_QUIZ que já roda há meses no número da Karina.
// Quem vem do anúncio manda a frase; quem responde pesquisa, não. O que não
// casar aqui NÃO entra no agente — é repassado para o Hub, onde já existe o
// caminho que avisa a Karina.

// Núcleo distintivo da frase. É o que precisa aparecer na mensagem; o resto
// (saudação antes, emoji depois) não importa. Deliberadamente longo e
// específico: resposta de pesquisa não acerta isso por acidente.
import { perfilDaFrase } from './ruptura.js';

const NUCLEO = 'quero saber mais sobre o acompanhamento da table clinic';

// Núcleo da frase do funil da primeira consulta com a Evelyn (R$ 600, dez/2026).
// CONTRATO com public/js/comece-mensagem.js do aquisicao-table (FRASES.evelyn
// lá): a página monta a frase, o agente casa este trecho. Tem teste dos dois
// lados com o mesmo texto de exemplo.
const NUCLEO_EVELYN = 'primeira consulta com a evelyn';

// Núcleo da frase do botão "Falar com a equipe" dos modelos da Ruptura (turma
// de 8 semanas, dez/2026). CONTRATO com aquisicao-table/src/ruptura.js
// (FRASES_RUPTURA): o redirecionamento /ruptura/falar monta a frase, o agente
// casa este trecho e lê o perfil pelo resto (ruptura.js, perfilDaFrase).
// "A Primeira Ruptura" (o mapa de 7 dias) não casa: o trecho exige "sobre a
// ruptura" logo depois de "saber mais".
const NUCLEO_RUPTURA = 'quero saber mais sobre a ruptura';

// Normaliza para comparar: sem acento, sem caixa, sem pontuação, espaço único.
// A pessoa pode editar a frase no WhatsApp antes de mandar, e o celular dela
// pode trocar as aspas.
export function normalizarTexto(texto) {
  return String(texto || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Link de anúncio e de story usam a MESMA frase núcleo com uma palavra de
// origem diferente, para a atribuição não depender de UTM (que não existe no
// WhatsApp).
const ORIGENS = [
  { origem: 'anuncio', marcas: ['vim pelo anuncio', 'vi o anuncio', 'pelo anuncio'] },
  { origem: 'story',   marcas: ['vim pelo story', 'vim pelos stories', 'pelo story', 'pelos stories'] },
  { origem: 'bio',     marcas: ['vim pela bio', 'pelo perfil', 'pela bio'] },
  // tableclinic.com.br. 'site' e 'blog' são separados de propósito: o site é
  // movido a busca, e a pergunta que decide investir em conteúdo é se o artigo
  // converte ou só traz visita.
  { origem: 'blog',    marcas: ['vim pelo blog', 'pelo blog', 'vim pelo artigo', 'pelo artigo'] },
  { origem: 'site',    marcas: ['vim pelo site', 'pelo site'] },
  { origem: 'tiktok',  marcas: ['vim pelo tiktok', 'pelo tiktok', 'vi no tiktok'] },
];

/**
 * Click-to-WhatsApp do Meta: quando o plano da Z-API entrega o bloco de
 * referral, ele traz o anúncio de origem. É um bônus de atribuição, nunca um
 * requisito — o fluxo inteiro funciona sem isto.
 */
export function extrairCtwa(body = {}) {
  const ref = body.referral || body.referralAd || body.adReferral || null;
  const clid = body.ctwaClid || body.ctwa_clid || ref?.ctwaClid || ref?.ctwa_clid || null;
  const sourceId = ref?.sourceId || ref?.source_id || ref?.adId || ref?.ad_id || null;
  if (!ref && !clid && !sourceId) return null;
  return {
    ctwaClid: clid || null,
    sourceId: sourceId || null,
    sourceType: ref?.sourceType || ref?.source_type || null,
    headline: ref?.headline || ref?.body || null,
  };
}

/**
 * Decide se esta mensagem abre uma conversa do inbound.
 *
 * Casa por CONTEÚDO (o núcleo da frase) ou por REFERRAL do click-to-WhatsApp.
 * Qualquer outra coisa devolve match false e segue para o repasse ao Hub.
 */
export function detectarEntrada(body = {}, texto = '') {
  const ctwa = extrairCtwa(body);
  const norm = normalizarTexto(texto);
  const temNucleo = norm.includes(NUCLEO);

  // Funil da primeira consulta com a Evelyn (página /consulta-evelyn): frase
  // própria, origem própria, e o agente entra no modo consulta_evelyn. Só vale
  // quando a frase da Table NÃO está na mensagem, para um relato da bio que
  // cite a Evelyn não trocar a lead de funil.
  if (!temNucleo && norm.includes(NUCLEO_EVELYN)) {
    return { match: true, origem: 'evelyn', ctwa, viaReferral: false };
  }

  // Botão dos modelos da Ruptura: modo ruptura, com o perfil da frase.
  if (!temNucleo && norm.includes(NUCLEO_RUPTURA)) {
    return { match: true, origem: 'ruptura', perfil: perfilDaFrase(norm), ctwa, viaReferral: false };
  }

  if (!temNucleo && !ctwa) return { match: false, origem: null, ctwa: null };

  let origem = null;
  for (const o of ORIGENS) {
    if (o.marcas.some(m => norm.includes(m))) { origem = o.origem; break; }
  }
  // Sem palavra de origem na frase: se o Meta mandou referral, é anúncio;
  // senão é link direto (bio, print compartilhado, alguém que copiou a frase).
  if (!origem) origem = ctwa ? 'anuncio' : 'direto';

  return { match: true, origem, ctwa, viaReferral: !temNucleo && !!ctwa };
}

export const NUCLEO_FRASE = NUCLEO;
export const NUCLEO_FRASE_EVELYN = NUCLEO_EVELYN;
export const NUCLEO_FRASE_RUPTURA = NUCLEO_RUPTURA;

// As frases do botão da Ruptura, iguais às de aquisicao-table/src/ruptura.js.
// Fora de FRASES de propósito: lá ficam as origens de captação (anúncio, bio,
// story...); estas vêm de um disparo para quem já conhece a Table.
export const FRASES_RUPTURA = {
  pr:    'Oi! Comprei o Protocolo Raiz e quero saber mais sobre A Ruptura.',
  valor: 'Oi! Quero saber mais sobre A Ruptura e as formas de pagamento.',
  geral: 'Oi! Quero saber mais sobre A Ruptura.',
};

// Frases prontas para montar os links. Mantidas aqui porque o link do anúncio
// e o matcher têm de mudar juntos: se divergirem, a lead cai no repasse.
export const FRASES = {
  anuncio: 'Oi! Vim pelo anúncio e quero saber mais sobre o acompanhamento da Table Clinic',
  story:   'Oi! Vim pelo story e quero saber mais sobre o acompanhamento da Table Clinic',
  bio:     'Oi! Vim pela bio e quero saber mais sobre o acompanhamento da Table Clinic',
  // Sem palavra de origem por decisao do Felipe (25/10/2026): o link do site
  // fala so do interesse. Custo assumido: a conversa entra como 'direto'.
  // As marcas de 'site' em ORIGENS continuam la para os links antigos que ja
  // circulam com a frase anterior.
  site:    'Oi! Quero saber mais sobre o acompanhamento da Table Clinic',
  blog:    'Oi! Vim pelo blog e quero saber mais sobre o acompanhamento da Table Clinic',
  tiktok:  'Oi! Vim pelo TikTok e quero saber mais sobre o acompanhamento da Table Clinic',
  // Funil da primeira consulta com a Evelyn: entra no modo consulta_evelyn.
  evelyn:  'Oi! Quero saber mais sobre a primeira consulta com a Evelyn Liu.',
};

// ─── Respostas da página de perguntas da bio (/comece, aquisicao-table) ──────
//
// Desde dez/2026 o botão da bio não abre mais o WhatsApp direto: abre uma
// página com as perguntas (o que já tentou, o que mais pesa, com as palavras
// dela), nome e WhatsApp. As respostas montam a mensagem que a própria lead
// envia, com a frase da bio no topo. O telefone vai também para o
// /webhook/inbound/pagina, só para o resgate: se a mensagem não chegar, o
// agente chama primeiro (ver paginaResgate.js).
//
// A página NÃO pergunta horário: turno e dias saem da conversa, quando ela
// aceitar a pré-consulta. O agente continua qualificando e persuadindo; a
// página só poupa as perguntas que ela já respondeu.
//
// Por que perguntar na página e não na conversa: medido em 06/12/2026, a bio no
// WhatsApp agendava igual ao formulário antigo (~25%), mas só metade das
// agendadas comparecia, contra 77% no formulário. E as respostas que mais
// separavam quem realizava e fechava eram o histórico de tentativas e o relato
// com as palavras dela.
//
// CONTRATO com public/Funil/comece.html do aquisicao-table: os rótulos abaixo
// (antes dos dois pontos) e os textos das opções. Mudou lá, muda aqui, e o
// teste "mensagem da página" trava os dois lados com o mesmo texto de exemplo.
// Lê tolerante (sem acento, sem caixa, a lead pode editar antes de mandar), e
// o que não reconhece simplesmente não entra: o agente pergunta o que faltar.

export const ROTULOS_PAGINA = {
  tentativas: 'ja tentei',
  padrao: 'o que mais pesa',
  relato: 'com minhas palavras',
};

// Ordem importa: o primeiro trecho que casar vence dentro de cada item.
const TENTATIVAS_PAGINA = [
  ['ainda nao tentei', 'nenhum'],
  ['dieta', 'dieta'],
  ['carboidrato', 'dieta'],
  ['jejum', 'jejum'],
  ['nutricao comportamental', 'nutri_comp'],
  ['nutricionista', 'nutri'],
  ['terapia', 'psi'],
  ['psicolog', 'psi'],
  ['psiquiatra', 'psi'],
  ['medicacao', 'remedio'],
  ['remedio', 'remedio'],
  ['programa online', 'coach'],
  ['coach', 'coach'],
  ['bariatrica', 'cirurgia'],
];

const PADROES_PAGINA = [
  ['ansiedade ou estresse', 'escape'],
  ['perco o controle', 'ciclo'],
  ['culpa', 'culpa'],
  ['nao me reconheco', 'autoestima'],
  ['rotina', 'rotina'],
  ['saude', 'saude'],
];

// Uma linha "Rótulo: valor". Procura o rótulo no texto normalizado de cada
// linha, para sobreviver a emoji, aspas trocadas e acento comido.
function linhaDoRotulo(linhas, rotulo) {
  for (const original of linhas) {
    const i = original.indexOf(':');
    if (i < 0) continue;
    if (normalizarTexto(original.slice(0, i)) === rotulo) return original.slice(i + 1).trim();
  }
  return null;
}

// Divide ANTES de normalizar: normalizarTexto apaga a vírgula, e aí "dieta,
// nutricionista e terapia" virava um item só.
function itensDaLista(valor) {
  return String(valor || '')
    .split(/[,;]|\s+ou\s+|\s+e\s+/i)
    .map(normalizarTexto)
    .filter(Boolean);
}

/**
 * Lê as respostas da página na primeira mensagem. Devolve null quando a
 * mensagem não veio da página (nenhum rótulo reconhecido): aí o fluxo segue o
 * de sempre, com o agente perguntando tudo na conversa.
 */
export function extrairRespostasDaPagina(texto = '') {
  const linhas = String(texto || '').split(/\r?\n/);

  const brutoTentativas = linhaDoRotulo(linhas, ROTULOS_PAGINA.tentativas);
  const brutoPadrao = linhaDoRotulo(linhas, ROTULOS_PAGINA.padrao);
  const brutoRelato = linhaDoRotulo(linhas, ROTULOS_PAGINA.relato);
  if (brutoTentativas == null && brutoPadrao == null) return null;

  const tentativas = [];
  for (const item of itensDaLista(brutoTentativas || '')) {
    const achou = TENTATIVAS_PAGINA.find(([trecho]) => item.includes(trecho));
    if (achou && !tentativas.includes(achou[1])) tentativas.push(achou[1]);
  }
  // "Ainda não tentei nada" junto com outra coisa é contradição de quem marcou
  // e depois mudou de ideia: vale o que ela tentou.
  const tentativasLimpas = tentativas.length > 1 ? tentativas.filter(t => t !== 'nenhum') : tentativas;

  const normPadrao = normalizarTexto(brutoPadrao || '');
  const padrao = normPadrao ? (PADROES_PAGINA.find(([trecho]) => normPadrao.includes(trecho))?.[1] || null) : null;

  const nomeBruto = String(texto).match(/meu nome (?:é|e)\s+([\p{L}' -]{2,40})/iu)?.[1] || '';
  const nome = nomeBruto.trim().split(/\s+/)[0] || '';

  const relato = (brutoRelato || '').trim().slice(0, 600);

  return {
    tentativas: tentativasLimpas,
    padrao,
    relato,
    nome,
    // "Só nada ainda": quem marcou que nunca tentou nada. Em 37 leads assim do
    // formulário antigo (jul-out/2026), nenhuma realizou a pré-consulta.
    soNadaAinda: tentativasLimpas.length === 1 && tentativasLimpas[0] === 'nenhum',
  };
}
