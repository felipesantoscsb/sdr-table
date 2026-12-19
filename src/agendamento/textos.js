// Textos do agendamento direto. FIXOS de propósito: o Felipe aprova cada um,
// e texto gerado pelo modelo não tem como passar por aprovação. Mudar aqui =
// pedir aprovação de novo.

import { rotuloOpcao, rotuloLongo, rotuloRelativo, horaTexto } from './regras.js';

const NUM = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣'];

export function primeiroNome(nome) {
  const n = String(nome || '').trim().split(/\s+/)[0] || '';
  if (!n || /^(lead|voce|você)$/i.test(n)) return '';
  return n.charAt(0).toUpperCase() + n.slice(1).toLowerCase();
}

function listaOpcoes(opcoes) {
  return opcoes.map((iso, i) => `${NUM[i]} ${rotuloOpcao(iso)}`).join('\n');
}

function abertura(nome, tipo = 'padrao') {
  const n = primeiroNome(nome);
  if (tipo === 'pr') {
    // Primeira mensagem para quem comprou o Protocolo Raiz e preencheu o
    // formulário: é o agente que puxa a conversa, então se apresenta.
    return `Oi${n ? `, ${n}` : ''}! Tudo bem? Aqui é da Table Clinic 🌿 Recebemos o seu formulário do Protocolo Raiz, obrigada! `
      + 'O próximo passo é a sua pré-consulta: uma conversa por vídeo com a Elena, nutricionista da nossa equipe, e já consigo deixar marcada por aqui.';
  }
  return `Que bom${n ? `, ${n}` : ''}! Já consigo deixar sua pré-consulta marcada por aqui mesmo. `
    + 'Ela é por vídeo, com a Elena, nutricionista da nossa equipe.';
}

/**
 * Antes de olhar a agenda: pergunta o dia da semana e o turno (regra do
 * Felipe, 15/12). Se a lead já disse um dos dois, pergunta só o que falta.
 */
export function textoPedePreferencia({ nome, preferencias = {}, tipoAbertura = 'padrao' }) {
  const temDia = (preferencias.dias || []).length > 0;
  const temTurno = (preferencias.turnos || []).length > 0;
  const pergunta = temTurno && !temDia
    ? 'Qual dia da semana fica melhor pra você?'
    : temDia && !temTurno
      ? 'E qual turno fica melhor pra você: manhã, tarde ou noite?'
      : 'Qual dia da semana e qual turno (manhã, tarde ou noite) ficam melhores pra você?';
  return [abertura(nome, tipoAbertura), '', pergunta].join('\n');
}

/** Segunda tentativa, quando a resposta não trouxe dia nem turno. */
export const TEXTO_PEDE_PREFERENCIA_DE_NOVO = 'Me diz só o dia da semana e o turno que costumam ser melhores pra você (por exemplo: terça à tarde), que eu já vejo os horários da Elena 🙂';

/**
 * Oferta de horários. Quando a pergunta de dia/turno já foi feita, não repete
 * a apresentação (jaApresentou).
 */
const SE_NAO_DER = 'Se não der, é só me dizer outro dia ou turno que eu procuro 😊';

export function textoOferta({ nome, opcoes, casouPreferencia = true, temPreferencia = true, jaApresentou = false, tipoAbertura = 'padrao' }) {
  // Um horário só (decisão do Felipe, 19/12/2026): não encher a lead de opções.
  if (opcoes.length === 1) {
    const h = `*${rotuloLongo(opcoes[0])}*`;
    const frase = !temPreferencia
      ? `O próximo horário da Elena é ${h}. Pode ser?`
      : casouPreferencia
        ? `A Elena tem horário ${h}. Pode ser?`
        : `Nesse período a agenda da Elena já está cheia 😕 O horário mais próximo que ela tem é ${h}. Pode ser?`;
    return [...(jaApresentou ? [] : [abertura(nome, tipoAbertura), '']), frase, '', SE_NAO_DER].join('\n');
  }
  const intro = !temPreferencia
    ? 'Estes são os próximos horários da Elena:'
    : casouPreferencia
      ? 'No período que você comentou, a Elena tem estes horários:'
      : 'No período que você comentou a agenda da Elena já está cheia, mas tenho estes horários:';
  return [
    ...(jaApresentou ? [] : [abertura(nome, tipoAbertura), '']),
    intro,
    listaOpcoes(opcoes),
    '',
    'É só me responder com o número do horário que fica melhor pra você. Se nenhum servir, me avisa que eu procuro outros.',
  ].join('\n');
}

/** Nova rodada de horários (não serviu, horário tomado ou remarcação). */
export function textoOutrasOpcoes({ opcoes, motivo = 'outros' }) {
  if (opcoes.length === 1) {
    const h = `*${rotuloLongo(opcoes[0])}*`;
    const frase = {
      outros: `Claro! Então que tal ${h}?`,
      tomado: `Esse horário acabou de ser preenchido 😕 Mas a Elena tem ${h}. Pode ser?`,
      remarcar: `Sem problema, a gente remarca! A Elena tem ${h}. Pode ser?`,
    }[motivo] || `A Elena tem ${h}. Pode ser?`;
    return [frase, '', SE_NAO_DER].join('\n');
  }
  const abertura = {
    outros: 'Claro! Olhei de novo a agenda da Elena e tenho também:',
    tomado: 'Esse horário acabou de ser preenchido 😕 Mas tenho estes:',
    remarcar: 'Sem problema, a gente remarca! Estes são os horários que a Elena tem:',
  }[motivo] || 'Tenho estes horários:';
  return [abertura, listaOpcoes(opcoes), '', 'Qual fica melhor? É só responder com o número.'].join('\n');
}

/** Lembrete curto quando a resposta não deu para entender. */
export function textoPedeNumero({ opcoes }) {
  if (opcoes.length === 1) {
    return `Só pra eu marcar certinho: posso deixar sua pré-consulta para *${rotuloLongo(opcoes[0])}*? Me responde com sim ou não 🙂`;
  }
  return [
    'Só pra eu marcar certinho: qual destes horários você prefere?',
    listaOpcoes(opcoes),
    '',
    'Pode responder só com o número 🙂',
  ].join('\n');
}

/** Agendou. */
export function textoAgendado({ nome, inicio, meetLink }) {
  const n = primeiroNome(nome);
  return [
    `Prontinho${n ? `, ${n}` : ''}! Sua pré-consulta com a Elena está marcada para *${rotuloLongo(inicio)}*.`,
    '',
    meetLink
      ? `Ela acontece por vídeo, neste link: ${meetLink}`
      : 'O link da chamada eu te mando na véspera, junto com a confirmação.',
    '',
    'Na véspera eu te chamo aqui pra confirmar. Se precisar mudar o horário antes disso, é só me falar.',
  ].join('\n');
}

/** Remarcou. */
export function textoRemarcado({ nome, inicio, meetLink }) {
  const n = primeiroNome(nome);
  return [
    `Feito${n ? `, ${n}` : ''}! Sua pré-consulta com a Elena ficou para *${rotuloLongo(inicio)}*.`,
    meetLink ? `\nO link da chamada continua este: ${meetLink}` : '',
  ].join('\n').trim();
}

/**
 * Confirmação da véspera. Vale para quem o agente, a Karina ou o social
 * selling agendou; por isso diz sempre quem vai entrar em contato (regra do
 * Felipe, 15/12).
 */
export function textoConfirmacaoVespera({ nome, inicio, jornadaUrl, meetLink, nutri = 'Elena', agora = new Date() }) {
  const n = primeiroNome(nome);
  const quem = primeiroNome(nutri) || 'Elena';
  return [
    `Oi${n ? `, ${n}` : ''}! Tudo bem? Passando pra confirmar sua pré-consulta de *${rotuloRelativo(inicio, agora)}*.`,
    `\nQuem vai entrar em contato com você é a ${quem}, nutricionista da Table Clinic, que conduz a sua pré-consulta.`,
    jornadaUrl ? `\nPreparamos uma página com a sua jornada pra você ver antes da conversa:\n${jornadaUrl}` : '',
    meetLink ? `\nO link da chamada é este: ${meetLink}` : '',
    '\nVocê confirma? Se precisar remarcar, é só me falar por aqui.',
  ].join('\n').trim();
}

export function textoConfirmou({ inicio, nutri = 'Elena' }) {
  return `Perfeito, está confirmado! A ${primeiroNome(nutri) || 'Elena'} te espera às ${horaTexto(inicio)}. Até lá 🌿`;
}

export function textoCancelou({ nome }) {
  const n = primeiroNome(nome);
  return `Tudo bem${n ? `, ${n}` : ''}, cancelei por aqui. Se quiser marcar de novo mais pra frente, é só me chamar 🌿`;
}

/** Ninguém da agenda tem horário. */
export const TEXTO_SEM_HORARIO = 'A agenda da Elena está cheia nos próximos dias. Já pedi pra equipe abrir um horário pra você, e a gente te chama por aqui assim que tiver, tá bom?';

/** Dúvida que o agente não responde, pedido fora do agendamento ou falha. */
export const TEXTO_PASSA_EQUIPE = 'Vou passar sua mensagem pra equipe, e alguém te responde por aqui em breve 🙂';

/** Falha técnica ao marcar: a lead não pode ficar achando que marcou. */
export const TEXTO_FALHA = 'Tive um probleminha pra registrar o horário no sistema. Já avisei a equipe, e a gente te confirma por aqui em seguida.';

/** Já tinha pré-consulta futura marcada. */
export function textoJaAgendada({ inicio }) {
  return `Vi aqui que você já tem uma pré-consulta marcada para ${rotuloLongo(inicio)} 🙂 Se quiser mudar esse horário, é só me dizer.`;
}

/** Aviso interno (para a Karina, ou para a Elena e o Felipe no recesso). */
export function avisoHumano({ rotulo, nome, phone, detalhe, textoDaLead, canal, recesso }) {
  const limpo = String(phone || '').replace(/\D/g, '');
  return [
    `📅 *AGENDAMENTO DIRETO — PRECISA DE VOCÊ*`,
    '',
    rotulo,
    '',
    `👤 *${nome || limpo}*`,
    `📲 Conversa no número ${canal === 'inbound' ? 'do inbound (4151)' : 'do SDR'}`,
    detalhe ? `\n${detalhe}` : null,
    textoDaLead ? `\n💬 Última mensagem: "${String(textoDaLead).slice(0, 300)}"` : null,
    '',
    recesso
      ? '➡️ O agente parou de responder esta lead. Chame ela pelo seu WhatsApp e resolva com ela.'
      : '➡️ O agente parou de responder esta lead. Assuma a conversa.',
    `🔗 https://wa.me/${limpo}`,
  ].filter(l => l !== null).join('\n');
}

/** Aviso informativo para a Karina enquanto ela trabalha (nada a fazer). */
export function avisoAgendou({ nome, phone, inicio, remarcacao = false }) {
  const limpo = String(phone || '').replace(/\D/g, '');
  return `🤖 ${remarcacao ? 'Remarquei' : 'Agendei'} a pré-consulta de *${nome || limpo}* com a Elena: ${rotuloLongo(inicio)}.\nSe algo estiver errado, ajuste no Hub.\n🔗 https://wa.me/${limpo}`;
}
