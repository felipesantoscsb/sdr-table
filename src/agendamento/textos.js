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

/** Oferta de horários (primeira vez). */
export function textoOferta({ nome, opcoes, casouPreferencia = true }) {
  const n = primeiroNome(nome);
  return [
    `Que bom${n ? `, ${n}` : ''}! Já consigo deixar sua pré-consulta marcada por aqui mesmo. `
      + 'Ela é por vídeo, com a Elena, nutricionista da nossa equipe.',
    '',
    casouPreferencia
      ? 'Estes são os próximos horários dela:'
      : 'No período que você comentou a agenda dela já está cheia, mas tenho estes horários:',
    listaOpcoes(opcoes),
    '',
    'É só me responder com o número do horário que fica melhor pra você. Se nenhum servir, me avisa que eu procuro outros.',
  ].join('\n');
}

/** Nova rodada de horários (não serviu, horário tomado ou remarcação). */
export function textoOutrasOpcoes({ opcoes, motivo = 'outros' }) {
  const abertura = {
    outros: 'Claro! Olhei de novo a agenda da Elena e tenho também:',
    tomado: 'Esse horário acabou de ser preenchido 😕 Mas tenho estes:',
    remarcar: 'Sem problema, a gente remarca! Estes são os horários que a Elena tem:',
  }[motivo] || 'Tenho estes horários:';
  return [abertura, listaOpcoes(opcoes), '', 'Qual fica melhor? É só responder com o número.'].join('\n');
}

/** Lembrete curto quando a resposta não deu para entender. */
export function textoPedeNumero({ opcoes }) {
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

/** Confirmação da véspera. */
export function textoConfirmacaoVespera({ nome, inicio, jornadaUrl, meetLink, agora = new Date() }) {
  const n = primeiroNome(nome);
  return [
    `Oi${n ? `, ${n}` : ''}! Tudo bem? Passando pra confirmar sua pré-consulta com a Elena, nutricionista da Table Clinic, *${rotuloRelativo(inicio, agora)}*.`,
    jornadaUrl ? `\nPreparamos uma página com a sua jornada pra você ver antes da conversa:\n${jornadaUrl}` : '',
    meetLink ? `\nO link da chamada é este: ${meetLink}` : '',
    '\nVocê confirma? Se precisar remarcar, é só me falar por aqui.',
  ].join('\n').trim();
}

export function textoConfirmou({ inicio }) {
  return `Perfeito, está confirmado! A Elena te espera às ${horaTexto(inicio)}. Até lá 🌿`;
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
