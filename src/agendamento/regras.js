// Agendamento direto: regras puras (sem Redis, sem rede, sem modelo).
//
// Contexto (15/12/2026): a Karina entra de recesso de 19/12/2026 a 11/01/2027.
// O agente passa a marcar a pré-consulta sozinho, sempre com a Elena (nutri
// comercial), nos horários que ela abriu na agenda do Hub. Tudo atrás de
// AGENDAMENTO_DIRETO=true; sem a variável, o fluxo é o de sempre (handoff para
// a Karina agendar).

export const BRT_OFFSET_MS = -3 * 60 * 60 * 1000;

/** Liga o agendamento direto (oferta de horários no lugar do handoff de agenda). */
// Ligado no código desde 19/12/2026 (decisão do Felipe, recesso da Karina).
// AGENDAMENTO_DIRETO=false desliga e volta ao handoff normal para a Karina.
export function agendamentoDiretoLigado(env = process.env) {
  return String(env.AGENDAMENTO_DIRETO ?? '').trim().toLowerCase() !== 'false';
}

/** Confirmação da véspera: segue o agendamento direto, salvo AGENDAMENTO_CONFIRMACAO=false. */
export function confirmacaoLigada(env = process.env) {
  if (!agendamentoDiretoLigado(env)) return false;
  return String(env.AGENDAMENTO_CONFIRMACAO ?? '').trim().toLowerCase() !== 'false';
}

// Recesso da Karina: de 19/12/2026 até 10/01/2027 inclusive (ela volta em
// 11/01). AGENDAMENTO_RECESSO="AAAA-MM-DD..AAAA-MM-DD" troca as datas sem deploy.
const RECESSO_PADRAO = '2026-12-19..2027-01-10';

export function periodoRecesso(env = process.env) {
  const raw = String(env.AGENDAMENTO_RECESSO || RECESSO_PADRAO).trim();
  const m = raw.match(/^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/);
  return m ? { de: m[1], ate: m[2] } : null;
}

export function ymdBrt(agora = new Date()) {
  return new Date(new Date(agora).getTime() + BRT_OFFSET_MS).toISOString().slice(0, 10);
}

export function emRecesso(agora = new Date(), env = process.env) {
  const p = periodoRecesso(env);
  if (!p) return false;
  const hoje = ymdBrt(agora);
  return hoje >= p.de && hoje <= p.ate;
}

const NUMERO_FELIPE = '5511918253788';

/**
 * Para quem vai o caso que o agente não resolve.
 * - Karina trabalhando: só ela (é ela quem corrige, sem o Felipe no circuito).
 * - Recesso: a Elena, que é quem vai atender a lead e é dona da agenda (só
 *   ela abre horário novo), com o Felipe em cópia.
 * - Falha técnica: o Felipe sempre recebe, porque só ele conserta.
 */
export function destinosHumanos({ tipo = 'lead', agora = new Date(), env = process.env, karina, elena } = {}) {
  const lista = [];
  if (emRecesso(agora, env)) {
    if (elena) lista.push(elena);
    lista.push(NUMERO_FELIPE);
  } else {
    if (karina) lista.push(karina);
    if (tipo === 'tecnico') lista.push(NUMERO_FELIPE);
  }
  return [...new Set(lista.map(p => String(p).replace(/\D/g, '')).filter(Boolean))];
}

// ─── Datas em português ─────────────────────────────────────────────────────

const DIA_SEMANA = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const DIA_SEMANA_LONGO = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];
const SIGLA_DIA = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sab'];

function partes(iso) {
  const d = new Date(new Date(iso).getTime() + BRT_OFFSET_MS);
  return {
    dow: d.getUTCDay(), dia: d.getUTCDate(), mes: d.getUTCMonth() + 1,
    hora: d.getUTCHours(), minuto: d.getUTCMinutes(), ymd: d.toISOString().slice(0, 10),
  };
}

const dd = n => String(n).padStart(2, '0');
export function horaTexto(iso) {
  const p = partes(iso);
  return p.minuto ? `${p.hora}h${dd(p.minuto)}` : `${p.hora}h`;
}

/** "quarta, 16/12, às 14h" */
export function rotuloOpcao(iso) {
  const p = partes(iso);
  return `${DIA_SEMANA[p.dow]}, ${dd(p.dia)}/${dd(p.mes)}, às ${horaTexto(iso)}`;
}

/** "quarta-feira, 16/12, às 14h" */
export function rotuloLongo(iso) {
  const p = partes(iso);
  return `${DIA_SEMANA_LONGO[p.dow]}, ${dd(p.dia)}/${dd(p.mes)}, às ${horaTexto(iso)}`;
}

/** "amanhã, quarta-feira (16/12), às 14h" visto de `agora`. */
export function rotuloRelativo(iso, agora = new Date()) {
  const p = partes(iso);
  const hoje = ymdBrt(agora);
  const amanha = ymdBrt(new Date(new Date(agora).getTime() + 86400000));
  const prefixo = p.ymd === hoje ? 'hoje, ' : p.ymd === amanha ? 'amanhã, ' : '';
  return `${prefixo}${DIA_SEMANA_LONGO[p.dow]} (${dd(p.dia)}/${dd(p.mes)}), às ${horaTexto(iso)}`;
}

// ─── Preferência da lead ────────────────────────────────────────────────────

/**
 * Do que a lead disse ("terça ou quinta à tarde", "depois das 18h") para
 * dias e turnos. O inbound já entrega isso estruturado; o SDR do formulário
 * entrega texto livre em handoffTurno.
 */
export function preferenciasDoTexto(texto = '', agora = null) {
  const t = String(texto || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const turnos = [];
  if (/\bmanha|cedo\b/.test(t)) turnos.push('manha');
  if (/\btarde|almoco\b/.test(t)) turnos.push('tarde');
  if (/\bnoite|depois das (1[89]|2\d)|apos as (1[89]|2\d)|a partir das (1[89]|2\d)/.test(t)) turnos.push('noite');
  const dias = [];
  const mapa = [
    ['seg', /\bseg(unda)?\b/], ['ter', /\bter(ca)?\b/], ['qua', /\bqua(rta)?\b/],
    ['qui', /\bqui(nta)?\b/], ['sex', /\bsex(ta)?\b/], ['sab', /\bsab(ado)?\b/], ['dom', /\bdom(ingo)?\b/],
  ];
  for (const [sigla, re] of mapa) if (re.test(t)) dias.push(sigla);
  if (/fim de semana|final de semana/.test(t)) dias.push('sab', 'dom');
  if (/dia(s)? de semana|dia(s)? util|dias uteis|durante a semana/.test(t)) dias.push('seg', 'ter', 'qua', 'qui', 'sex');
  if (agora) {
    const diaBrt = (deslocDias) => SIGLA_DIA[new Date(new Date(agora).getTime() + BRT_OFFSET_MS + deslocDias * 86400000).getUTCDay()];
    if (/\bhoje\b/.test(t)) dias.push(diaBrt(0));
    if (/depois de amanha/.test(t)) dias.push(diaBrt(2));
    else if (/\bamanha\b/.test(t)) dias.push(diaBrt(1));
  }
  const qualquer = /tanto faz|qualquer (dia|horario|um|uma|hora)|pode ser qualquer|qualquer$|sou flexivel|tenho flexibilidade|livre (a semana|todos os dias)/.test(t);
  return { dias: [...new Set(dias)], turnos: [...new Set(turnos)], qualquer };
}

/** Preferência do inbound ({turnos:['tarde'], dias:['ter']}) no formato do Hub. */
export function preferenciasDoInbound(d = {}) {
  const dias = (d.dias || []).filter(x => SIGLA_DIA.includes(x));
  const turnos = (d.turnos || []).filter(x => ['manha', 'tarde', 'noite'].includes(x));
  if (dias.length || turnos.length) return { dias, turnos };
  return preferenciasDoTexto(d.texto || '');
}

// ─── Leitura rápida da resposta (antes do modelo) ───────────────────────────

const EMOJI_NUM = { '1️⃣': 1, '2️⃣': 2, '3️⃣': 3, '4️⃣': 4, '5️⃣': 5 };
// "segunda" fica de fora: é também o dia da semana. O modelo resolve.
const ORDINAL = { primeira: 1, primeiro: 1, terceira: 3, terceiro: 3 };

/**
 * Número da opção quando a resposta é inequívoca: "2", "opção 2", "2️⃣",
 * "a segunda", "pode ser a 3". Devolve null quando não dá para ter certeza
 * (aí quem decide é o modelo).
 */
export function opcaoEscolhida(texto, total) {
  const bruto = String(texto || '').trim();
  if (!bruto || bruto.length > 40) return null;
  for (const [e, n] of Object.entries(EMOJI_NUM)) if (bruto.includes(e)) return n <= total ? n : null;
  const t = bruto.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  // Hora tipo "14h" ou "às 9" não é número de opção.
  if (/\d\s*h\b|\d:\d|\bas \d/.test(t)) return null;
  const nums = t.match(/\d+/g) || [];
  if (nums.length === 1) {
    const n = Number(nums[0]);
    const resto = t.replace(nums[0], '').replace(/\b(opcao|a|o|pode ser|quero|fico com|numero|n|º|ª|por favor|pfv|pf|obrigad[ao]|sim|isso|essa|esse|ok)\b/g, '').replace(/[\s.,!:;°ºª-]/g, '');
    if (!resto && n >= 1 && n <= total) return n;
    return null;
  }
  if (nums.length) return null;
  const ords = Object.keys(ORDINAL).filter(o => new RegExp(`\\b${o}\\b`).test(t));
  if (ords.length === 1 && t.split(/\s+/).length <= 6 && ORDINAL[ords[0]] <= total) return ORDINAL[ords[0]];
  return null;
}

/** "sim", "confirmo", "confirmado", "👍", "pode confirmar", "estarei lá". */
export function confirmacaoInequivoca(texto) {
  const t = String(texto || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (!t || t.length > 60) return false;
  if (/\b(nao|remarc|cancel|desmarc|outro dia|outro horario|mudar|trocar|imprevisto|mas|porem|so que|atras|atrasar)\b/.test(t) || t.includes('?')) return false;
  return /^(👍|✅|🙏|sim|s|ss|confirmo|confirmado|confirmada|confirmadissimo|pode confirmar|confirma|ok|okay|certo|combinado|fechado|estarei la|vou sim|vou estar|com certeza|claro|perfeito|tudo certo)([\s!.,;😊🥰🙏👍✅🌿❤️]+.{0,30})?$/u.test(t);
}

/** Classificações aceitas por etapa (o que vier do modelo fora disso vira 'outro'). */
export const ACOES = {
  oferta: ['escolheu', 'outros_horarios', 'desistiu', 'pergunta', 'outro'],
  confirmacao: ['confirmou', 'remarcar', 'cancelou', 'pergunta', 'outro'],
  agendado: ['agradecimento', 'remarcar', 'cancelou', 'pergunta', 'outro'],
};

const SIGLAS_DIA = ['seg', 'ter', 'qua', 'qui', 'sex', 'sab', 'dom'];
const SIGLAS_TURNO = ['manha', 'tarde', 'noite'];

export function normalizarClassificacao(etapa, bruto = {}, totalOpcoes = 0) {
  const validas = ACOES[etapa === 'remarcacao' ? 'oferta' : etapa] || ACOES.oferta;
  const acao = validas.includes(bruto?.acao) ? bruto.acao : 'outro';
  let opcao = Number(bruto?.opcao);
  if (acao === 'escolheu' && !(Number.isInteger(opcao) && opcao >= 1 && opcao <= totalOpcoes)) {
    return { acao: 'outro', opcao: null };
  }
  if (acao !== 'escolheu') opcao = null;
  // Em "outros_horarios", o dia e o turno que ela diz que PODE (não os que recusa).
  const dias = acao === 'outros_horarios' ? [...new Set((bruto?.dias || []).filter(d => SIGLAS_DIA.includes(d)))] : [];
  const turnos = acao === 'outros_horarios' ? [...new Set((bruto?.turnos || []).filter(t => SIGLAS_TURNO.includes(t)))] : [];
  return { acao, opcao, dias, turnos };
}

/**
 * Aceite de um horário único ("pode ser?"): "sim", "pode", "pode ser",
 * "fechado", "bora", "ótimo"... Qualquer "não", "mas", pergunta, fica de fora.
 */
export function aceitouHorario(texto) {
  if (confirmacaoInequivoca(texto)) return true;
  const t = String(texto || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (!t || t.length > 50 || t.includes('?')) return false;
  if (/\b(nao|mas|porem|so que|outro|outra|melhor|prefiro|trocar|mudar)\b/.test(t)) return false;
  return /^(pode ser|pode sim|pode|bora|beleza|blz|otimo|show|isso|fechou|top|maravilha|perfeito|otima|excelente|marca|pode marcar|quero|quero sim|ta bom|esta bom|ta otimo|serve|serve sim|da sim|consigo|consigo sim)([\s!.,;😊🥰🙏👍✅🌿❤️]+.{0,30})?$/u.test(t);
}

/** Quantas rodadas de "nenhum desses serve" antes de passar para uma pessoa. */
export const MAX_RODADAS = 4;
/** Quantas respostas sem sentido seguidas antes de passar para uma pessoa. */
export const MAX_INDEFINIDAS = 2;
