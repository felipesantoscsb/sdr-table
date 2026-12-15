// Modo Ruptura no NÚMERO OFICIAL (Meta Cloud API), 15/12/2026.
//
// Quem responde a um disparo da Ruptura (campanhas da Reativação do Hub com
// oferta 'ruptura') é atendida pelo mesmo cérebro do modo ruptura
// (ruptura.js + prompt ruptura.txt), e a resposta sai pelo próprio número
// oficial, via Hub (POST /webhook/agente-oficial/enviar). Ninguém é mandada
// para o número do inbound.
//
// O Hub decide QUEM vem para cá (alvo da Ruptura, conversa 'agent_active',
// opt-out e "Agora não" filtrados antes). Aqui:
//   • resposta automática de outra empresa (bot de clínica, estúdio): ignora;
//   • cirurgia, doença ou luto: só acolhimento, sem oferta, e o agente sai;
//   • fora das 9h às 20h: a mensagem espera na fila e é respondida quando a
//     janela abre (dentro das 24h da Meta, que o Hub confere de novo);
//   • caso crítico (item 3): handoff para a Karina, que responde no CRM pelo
//     mesmo número.
// Perfil pela campanha: público pr_sem_ruptura = pr (JACOMECEI), campanha 21
// (valor pesou) = valor, as outras = geral; ex_paciente = cliente da Table,
// sem citar status clínico (o Hub não manda nada clínico).

import { safeGet, safeSet, safeDel, safeKeys } from '../redis.js';
import { generateRupturaReply } from '../ai/anthropic.js';
import { enviarPeloOficial, handoffOficial, encerrarOficial } from '../hub/client.js';
import { dentroDaJanelaSegura } from '../horario.js';
import { isBlocked, normalizePhone } from '../conversation/store.js';
import { aggregate } from '../conversation/aggregator.js';
import { PERFIS_RUPTURA } from './ruptura.js';

const PREFIXO = 'rupturaoficial:';
const PREFIXO_PENDENTE = 'rupturaoficial:pendente:';
const HISTORICO_MAX = 30;

// ─── Puro (testado sem rede) ───────────────────────────────────────────────

/** Perfil e vínculo pela campanha que ela recebeu. */
export function perfilDaCampanha(campanha = {}, env = process.env) {
  const ids = String(env.RUPTURA_CAMPANHAS_VALOR ?? '21').split(',').map(s => Number(s.trim())).filter(Boolean);
  let perfil = 'geral';
  if (campanha?.publico === 'pr_sem_ruptura') perfil = 'pr';
  else if (ids.includes(Number(campanha?.id)) || /valor pesou/i.test(campanha?.nome || '')) perfil = 'valor';
  return { perfil, clienteTable: campanha?.publico === 'ex_paciente' };
}

const semAcento = (t = '') => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

// Resposta automática de outra empresa: a pessoa do outro lado é um negócio e
// o WhatsApp Business dela respondeu sozinho ao nosso disparo.
const SINAIS_BOT = [
  /\bmensagem automatica\b/, /\bresposta automatica\b/, /\bassistente virtual\b/,
  /\bagradec\w*\s+(?:o\s+|seu\s+|o\s+seu\s+)?contato\b/, /\bobrigad[ao]\s+(?:pelo|por)\s+(?:seu\s+|o\s+seu\s+)?contato\b/,
  /\bno momento\s+(?:nao estou|estou fora|estou em atendimento|nao podemos)\b/, /\bfora (?:do|desse|deste) (?:horario|atendimento)\b/,
  /\bserao respondidas\b/, /^\W*bem[- ]vind[oa]\b/,
  /\bretornarei\b|\bretornaremos\b|\bresponderemos\b|\bem breve (?:te )?(?:retorno|respondo|retornamos|entrarei)\b|\bassim que possivel\b.{0,40}\b(?:retorn|respond|entr)/,
  /\bhorario de atendimento\b|\batendimento:\s*\n|\bsegunda a sexta\b/,
  /\b(?:escolha|digite|selecione)\s+(?:a\s+|uma\s+)?(?:opcao|o numero)\b/, /^\s*\*?[1-9]\)\*?\s/m,
  /\bseja (?:muito )?bem[- ]vind[oa](?:\(a\)|\(o\))?\s+(?:a|ao|à)\b/, /\bcomo (?:posso|podemos) (?:te |lhe )?ajudar\b/,
  /\bvalor da sessao\b/, /\bpacote com \d+ sessoes\b/, /\bentre em contato com\b/,
  /\bsou (?:a|o) \w+,? (?:a |o )?(?:assistente|secretaria|atendente)\b/,
];

/** Parece resposta automática de outra empresa? */
export function ehRespostaAutomatica(texto = '') {
  const t = semAcento(texto);
  if (!t.trim()) return false;
  const sinais = SINAIS_BOT.filter(re => re.test(t)).length;
  // Um sinal forte basta; os mais comuns ("como posso ajudar") pedem dois ou
  // texto longo, para não calar uma pessoa que escreveu "como posso ajudar?".
  const forte = /mensagem automatica|resposta automatica|assistente virtual|retornarei|retornaremos|serao respondidas|escolha a opcao|digite|horario de atendimento|agradec\w* (?:o |seu |o seu )?contato/.test(t);
  return forte || sinais >= 2 || (sinais >= 1 && t.length > 220);
}

/** Cirurgia, doença ou luto: só acolhimento. Devolve o tipo ou null. */
export function assuntoSensivel(texto = '') {
  const t = semAcento(texto);
  if (/\b(?:luto|faleceu|falecimento|falecid[oa]|morreu|perdi (?:a minha|o meu|minha|meu)\s+(?:mae|pai|filh[oa]|marido|esposa?|irma|irmao|avo|vo|amig[oa])|velorio|enterro)\b/.test(t)) return 'luto';
  if (/\b(?:cirurgi\w*|procedimento cirurgico|operar|operacao|vou ser operad[oa]|pos[- ]operatorio|internad[oa]|internacao|hospital)\b/.test(t)) return 'cirurgia';
  if (/\b(?:cancer|tumor|quimio\w*|radioterapia|doenca|doente|diagnostic\w*|tratamento (?:medico|oncologico)|infarto|avc)\b/.test(t)) return 'saude';
  return null;
}

export function textoAcolhimento(tipo) {
  if (tipo === 'luto') {
    return 'Sinto muito pela sua perda. Obrigada por contar pra gente. Cuida de você com calma agora, e quando quiser conversar, a gente está por aqui.';
  }
  if (tipo === 'cirurgia') {
    return 'Obrigada por contar pra gente. Desejamos que corra tudo bem e que a recuperação seja tranquila. Cuida de você agora, e quando quiser conversar, é só chamar por aqui.';
  }
  return 'Obrigada por contar pra gente. Desejamos que você fique bem. Cuida de você com calma agora, e quando quiser conversar, a gente está por aqui.';
}

export const PEDIDO_TEXTO_OFICIAL = 'Oi! Por aqui eu só consigo ler mensagem escrita. Me conta em texto o que você quer saber da Ruptura?';

/** Contexto do canal oficial, somado ao contexto do modo ruptura. */
export function contextoOficial({ mensagensDoAgente = 0, atrasoMin = 0 } = {}) {
  return [
    'CANAL: esta conversa é no WhatsApp OFICIAL da Table Clinic. Ela recebeu por aqui o convite da Evelyn para A Ruptura (mensagem com vídeo) e respondeu a ele. Você responde por este mesmo número.',
    'Se a Karina precisar entrar, ela fala com ela POR AQUI MESMO, neste número. Nunca diga "de outro número".',
    mensagensDoAgente === 0
      ? 'Esta é a sua PRIMEIRA mensagem nesta conversa: cumprimente como equipe da Evelyn e responda ao que ela escreveu, curto. Se ela só mandou carinho (coração, saudade, obrigada), agradeça com carinho e deixe o link, sem empurrar.'
      : '',
    atrasoMin >= 60 ? 'Ela escreveu há mais de uma hora e ainda não teve resposta: comece com um pedido de desculpa curto pela demora.' : '',
  ].filter(Boolean).join('\n');
}

// ─── Estado ────────────────────────────────────────────────────────────────

async function lerEstado(phone) {
  const raw = await safeGet(PREFIXO + phone);
  try { return raw ? JSON.parse(raw) : null; } catch { return null; }
}
async function gravarEstado(phone, estado) {
  await safeSet(PREFIXO + phone, JSON.stringify({ ...estado, atualizadoEm: new Date().toISOString() }));
}

// ─── Dependências (trocadas no teste) ──────────────────────────────────────

const producao = {
  gerar: generateRupturaReply, enviar: enviarPeloOficial, handoff: handoffOficial, encerrar: encerrarOficial,
  janelaAberta: () => dentroDaJanelaSegura(), agora: () => Date.now(), isBlocked,
};
let dep = { ...producao };
export function setRupturaOficialTestDependencies(o = {}) { dep = { ...producao, ...o }; }
export function resetRupturaOficialTestDependencies() { dep = { ...producao }; }

// ─── Condução ──────────────────────────────────────────────────────────────

/**
 * Recebe o que o Hub encaminhou. Grava a campanha (só na 1ª) e agrega as
 * mensagens que chegam juntas. `imediato` pula a agregação (teste, retomada).
 */
export async function receberOficial(payload = {}, { imediato = false } = {}) {
  const phone = normalizePhone(String(payload.phone || ''));
  if (!phone) return { ok: false, motivo: 'sem_telefone' };
  let estado = await lerEstado(phone);
  if (!estado || payload.campanha) {
    const { perfil, clienteTable } = perfilDaCampanha(payload.campanha || {});
    estado = {
      ...(estado || { historico: [], mensagensDoAgente: 0, linkEnviado: false, etapa: 'acolhimento' }),
      perfil: PERFIS_RUPTURA.includes(perfil) ? perfil : 'geral',
      clienteTable,
      campanhaId: payload.campanha?.id ?? estado?.campanhaId ?? null,
      campanhaNome: payload.campanha?.nome ?? estado?.campanhaNome ?? null,
      nome: payload.nome || estado?.nome || null,
      handoff: false, encerrada: false,
    };
    await gravarEstado(phone, estado);
  }
  const texto = String(payload.texto || '').trim() || `[${payload.tipo || 'midia'}]`;
  const recebidaEm = dep.agora();
  if (imediato) return processarOficial(phone, texto, { recebidaEm });
  aggregate(phone, texto, (p, combinado) => {
    processarOficial(p, combinado, { recebidaEm }).catch(err => console.error('[ruptura-oficial]', err.message));
  }, `oficial:${phone}`);
  return { ok: true, agregando: true };
}

export async function processarOficial(phone, texto, { recebidaEm = Date.now() } = {}) {
  const estado = (await lerEstado(phone)) || { historico: [], mensagensDoAgente: 0, perfil: 'geral', linkEnviado: false };
  const fim = (acao, extra = {}) => { console.log(`[ruptura-oficial] ${phone.slice(-4)} → ${acao}`); return { ok: true, acao, ...extra }; };

  if (await dep.isBlocked(phone)) return fim('bloqueado');
  if (estado.handoff || estado.encerrada) return fim('fora_do_agente');

  // Bot de outra empresa: nem resposta, nem modelo.
  if (ehRespostaAutomatica(texto)) {
    await gravarEstado(phone, { ...estado, botIgnorado: (estado.botIgnorado || 0) + 1 });
    return fim('bot_ignorado');
  }

  // Fora das 9h às 20h: espera a janela abrir.
  if (!dep.janelaAberta()) {
    const raw = await safeGet(PREFIXO_PENDENTE + phone);
    let pend; try { pend = raw ? JSON.parse(raw) : null; } catch { pend = null; }
    const textos = [...(pend?.textos || []), texto];
    await safeSet(PREFIXO_PENDENTE + phone, JSON.stringify({ textos, recebidaEm: pend?.recebidaEm || recebidaEm }));
    return fim('esperando_janela');
  }

  const historico = [...(estado.historico || []), { role: 'user', content: texto }].slice(-HISTORICO_MAX);

  // Cirurgia, doença ou luto: só acolhimento, e o agente sai sem chamar ninguém.
  const sensivel = assuntoSensivel(texto);
  if (sensivel) {
    const msg = textoAcolhimento(sensivel);
    const envio = await dep.enviar({ phone, body: msg });
    if (!envio.ok) return fim('recusado_pelo_hub', { motivo: envio.motivo });
    await dep.encerrar({ phone, motivo: `acolhimento_${sensivel}`, resumo: 'O agente acolheu e saiu da conversa, sem oferta. Não precisa responder agora.' });
    await gravarEstado(phone, { ...estado, historico: [...historico, { role: 'assistant', content: msg }], encerrada: true, mensagensDoAgente: (estado.mensagensDoAgente || 0) + 1 });
    return fim(`acolhimento_${sensivel}`, { leadMessage: msg });
  }

  // Áudio, foto, figurinha: pede texto.
  if (/^\[\w+\]$/.test(texto)) {
    const envio = await dep.enviar({ phone, body: PEDIDO_TEXTO_OFICIAL });
    if (!envio.ok) return fim('recusado_pelo_hub', { motivo: envio.motivo });
    await gravarEstado(phone, { ...estado, historico: [...historico, { role: 'assistant', content: PEDIDO_TEXTO_OFICIAL }] });
    return fim('pediu_texto', { leadMessage: PEDIDO_TEXTO_OFICIAL });
  }

  const atrasoMin = Math.round((dep.agora() - recebidaEm) / 60000);
  const r = await dep.gerar({
    historico: estado.historico || [],
    mensagem: texto,
    nome: estado.nome || '',
    perfil: estado.perfil || 'geral',
    mensagensDoAgente: estado.mensagensDoAgente || 0,
    linkEnviado: estado.linkEnviado === true,
    clienteTable: estado.clienteTable === true,
    canal: 'oficial',
    contextoExtra: contextoOficial({ mensagensDoAgente: estado.mensagensDoAgente || 0, atrasoMin }),
  });

  if (!r.ok) {
    await dep.handoff({ phone, motivo: 'erro_tecnico', resumo: 'O agente não conseguiu gerar resposta válida. Ela está esperando.', nome: estado.nome, textoDaLead: texto, campanha: estado.campanhaNome });
    await gravarEstado(phone, { ...estado, historico, handoff: true });
    return fim('handoff_erro_tecnico');
  }

  let novo = { ...estado, historico };
  if (r.leadMessage) {
    const envio = await dep.enviar({ phone, body: r.leadMessage });
    if (!envio.ok) {
      // Janela de 24h fechou antes da resposta: a Karina retoma com modelo.
      if (envio.motivo === 'janela_24h_fechada') {
        await dep.handoff({ phone, motivo: 'janela_fechada', resumo: 'A janela de 24h fechou antes de o agente responder. Só dá para retomar com modelo aprovado.', nome: estado.nome, textoDaLead: texto, campanha: estado.campanhaNome });
        await gravarEstado(phone, { ...novo, handoff: true });
      } else {
        await gravarEstado(phone, novo);
      }
      return fim('recusado_pelo_hub', { motivo: envio.motivo });
    }
    novo = {
      ...novo,
      historico: [...historico, { role: 'assistant', content: r.leadMessage }].slice(-HISTORICO_MAX),
      mensagensDoAgente: (estado.mensagensDoAgente || 0) + 1,
      linkEnviado: r.linkEnviado === true || estado.linkEnviado === true,
      etapa: r.etapa,
      nome: r.nome || estado.nome || null,
    };
  }

  if (r.redflag || r.handoff) {
    await dep.handoff({
      phone,
      motivo: r.redflag ? 'redflag' : r.handoffMotivo,
      resumo: r.redflag ? (r.redflagMotivo || 'Sinal de sofrimento na conversa.') : r.sdrBriefing,
      nome: novo.nome, textoDaLead: texto, campanha: estado.campanhaNome,
    });
    novo.handoff = true;
  }
  await gravarEstado(phone, novo);
  return fim(r.redflag ? 'redflag' : r.handoff ? `handoff_${r.handoffMotivo}` : `etapa_${r.etapa}`, { leadMessage: r.leadMessage, r });
}

/** Retomada (script): grava o estado como se o agente tivesse respondido. */
export async function receberEstadoRetomada({ phone, campanha = {}, ela = '', texto = '', perfil } = {}) {
  const tel = normalizePhone(String(phone || ''));
  const base = perfilDaCampanha(campanha || {});
  await gravarEstado(tel, {
    perfil: perfil || base.perfil, clienteTable: base.clienteTable,
    campanhaId: campanha?.id ?? null, campanhaNome: campanha?.nome ?? null,
    historico: [{ role: 'user', content: ela || '' }, { role: 'assistant', content: texto }],
    mensagensDoAgente: 1, linkEnviado: texto.includes('evelynliu.com.br/ruptura'), etapa: 'oferta',
    handoff: false, encerrada: false, retomadaEm: new Date().toISOString(),
  });
}

// ─── Fila de quem escreveu fora das 9h às 20h ──────────────────────────────

export async function processarPendentesOficial() {
  if (!dep.janelaAberta()) return 0;
  const chaves = await safeKeys(`${PREFIXO_PENDENTE}*`);
  let n = 0;
  for (const chave of chaves) {
    const phone = chave.slice(PREFIXO_PENDENTE.length);
    const raw = await safeGet(chave);
    await safeDel(chave);
    let pend; try { pend = raw ? JSON.parse(raw) : null; } catch { pend = null; }
    if (!pend?.textos?.length) continue;
    await processarOficial(phone, pend.textos.join('\n'), { recebidaEm: pend.recebidaEm || Date.now() })
      .catch(err => console.error(`[ruptura-oficial] pendente ${phone.slice(-4)}: ${err.message}`));
    n++;
  }
  return n;
}

export function startRupturaOficialJob() {
  setInterval(() => processarPendentesOficial().catch(err => console.error('[ruptura-oficial] fila:', err.message)), 60 * 1000);
}

/** Webhook do Hub. Mesmo segredo do cancelamento da cadência do quiz. */
export async function handleRupturaOficial(req, res) {
  const secret = req.headers['x-webhook-secret'] || req.body?.secret;
  if (!process.env.WEBHOOK_SECRET || secret !== process.env.WEBHOOK_SECRET) {
    return res.status(401).json({ ok: false, error: 'Não autorizado' });
  }
  res.status(202).json({ ok: true });
  receberOficial(req.body || {}).catch(err => console.error('[ruptura-oficial]', err.message));
}
