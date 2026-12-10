// Follow-up do funil da primeira consulta com a Evelyn (modo consulta_evelyn).
//
// Até 10/12/2026 quem parava de responder ficava parada: o inbound não tinha
// retomada nenhuma. No primeiro dia foram 6 conversas, 1 venda e 5 em silêncio,
// três delas logo depois de ouvir o preço.
//
// Quem recebe, e quantas vezes (depois da última mensagem do agente):
// - ouviu o preço e sumiu: 2 toques (dia seguinte e 2 dias depois);
// - recebeu o link e sumiu: 1 toque (que também pega quem pagou e não avisou);
// - não respondeu o acolhimento (inclusive o resgate da página): 1 toque.
// Se ela responder, a contagem zera para o próximo silêncio, com teto de
// TOQUES_TOTAIS na conversa inteira. Pouco volume de propósito: o número já
// perdeu qualidade com a sequência de recuperação em julho/2026.
//
// Nunca: depois do handoff (venda, dúvida, pediu humano), de "agora não"
// (etapa encerrada), com número bloqueado, ou se o Hub disser que ela é
// paciente ou já comprou. Só no horário da equipe, como tudo que o SDR inicia.
//
// EVELYN_FOLLOWUP=false desliga sem deploy.
import { safeSet, safeDel, safeKeys, getRedis } from '../redis.js';
import {
  normalizePhone, isBlocked, isHandedOff, getHistory, getInboundState, setInboundState,
  getConversationMode, addMessage,
} from '../conversation/store.js';
import { dentroDoHorario } from '../horario.js';
import { travarAbertura, destravarAbertura } from './guardas.js';
import { verificarElegibilidadeContatoSdr, bloqueioDefinitivoSdr } from '../hub/client.js';
import { sendInboundMessage } from '../zapi/senderInbound.js';
import { MODO_CONSULTA_EVELYN } from './consultaEvelyn.js';

const HORA = 60 * 60 * 1000;
const CHECK_MS = 10 * 60 * 1000;
const TTL_SEG = 14 * 24 * 60 * 60;
export const TOQUES_TOTAIS = 3;
const VELHA_MS = 7 * 24 * HORA;   // silêncio de mais de uma semana: retomar soa fora de contexto

export function followupLigado(env = process.env) {
  return env.EVELYN_FOLLOWUP !== 'false';
}

function horas(env, nome, padrao) {
  const n = Number(env[nome]);
  return (Number.isFinite(n) && n > 0 ? n : padrao) * HORA;
}

/** Qual retomada cabe a esta conversa. */
export function tipoDeFollowup(inbound = {}) {
  if (inbound.linkEnviado === true) return { tipo: 'link', max: 1 };
  if (inbound.precoApresentado === true) return { tipo: 'preco', max: 2 };
  return { tipo: 'acolhimento', max: 1 };
}

/**
 * Decide, só com o estado da conversa, se é hora de retomar. Pura.
 * Devolve { acao: 'enviar', tipo, toque } | { acao: 'esperar' } | { acao: 'encerrar', motivo }.
 */
export function proximoFollowup({ modo, handedOff = false, inbound = {}, ultimoPapel = null }, agora = Date.now(), env = process.env) {
  if (modo !== 'inbound' || inbound.modo !== MODO_CONSULTA_EVELYN) return { acao: 'encerrar', motivo: 'fora_do_modo' };
  if (handedOff) return { acao: 'encerrar', motivo: 'handoff' };
  if (inbound.etapa === 'encerrada' || inbound.etapa === 'pago') return { acao: 'encerrar', motivo: `etapa_${inbound.etapa}` };
  // Ela falou por último: a conversa está com o agente, não é silêncio dela.
  if (ultimoPapel !== 'assistant') return { acao: 'esperar' };

  const { tipo, max } = tipoDeFollowup(inbound);
  const feitos = inbound.followups || 0;
  if (feitos >= max || (inbound.followupsTotal || 0) >= TOQUES_TOTAIS) return { acao: 'encerrar', motivo: 'toques_esgotados' };

  const base = Date.parse(feitos > 0 ? inbound.ultimoFollowupEm : inbound.ultimaRespostaEm);
  if (!Number.isFinite(base)) return { acao: 'encerrar', motivo: 'sem_data' };
  if (agora - base > VELHA_MS) return { acao: 'encerrar', motivo: 'silencio_antigo' };

  const espera = feitos === 0
    ? horas(env, 'EVELYN_FOLLOWUP_1_HORAS', 20)
    : horas(env, 'EVELYN_FOLLOWUP_2_HORAS', 48);
  if (agora - base < espera) return { acao: 'esperar' };
  return { acao: 'enviar', tipo, toque: feitos + 1, max };
}

const k = {
  fila: (phone) => `evelyn_followup:${phone}`,
  backfill: 'evelyn_followup_backfill_v1',
};

const producao = {
  safeSet, safeDel, safeKeys, isBlocked, isHandedOff, getHistory, getInboundState, setInboundState,
  getConversationMode, addMessage, dentroDoHorario, travarAbertura, destravarAbertura,
  verificarElegibilidade: verificarElegibilidadeContatoSdr,
  enviar: (phone, texto) => sendInboundMessage(phone, texto),
  gerarFollowup: async (args) => (await import('../ai/anthropic.js')).generateConsultaEvelynFollowup(args),
  agora: () => Date.now(),
  preencherFila: () => preencherFilaUmaVez(),
};
let dep = { ...producao };
export function setFollowupEvelynTestDependencies(o = {}) { dep = { ...producao, ...o }; filaPreenchida = false; }
export function resetFollowupEvelynTestDependencies() { dep = { ...producao }; }

/** Põe a conversa na fila de retomada. Chamado a cada mensagem do agente neste modo. */
export async function acompanharFollowupEvelyn(phoneRaw) {
  const phone = normalizePhone(String(phoneRaw || ''));
  if (phone) await dep.safeSet(k.fila(phone), '1', 'EX', TTL_SEG);
}

/** Uma conversa: decide e, se for a hora, retoma. Exportada para teste. */
export async function processarFollowupEvelyn(phone) {
  const [modo, handedOff, inbound, history] = await Promise.all([
    dep.getConversationMode(phone), dep.isHandedOff(phone), dep.getInboundState(phone), dep.getHistory(phone),
  ]);
  const ultimoPapel = (history || []).at(-1)?.role || null;
  const d = proximoFollowup({ modo, handedOff, inbound, ultimoPapel }, dep.agora());
  if (d.acao === 'esperar') return d;
  if (d.acao === 'encerrar') {
    await dep.safeDel(k.fila(phone));
    return d;
  }
  if (await dep.isBlocked(phone)) {
    await dep.safeDel(k.fila(phone));
    return { acao: 'encerrar', motivo: 'bloqueado' };
  }
  // Paciente ou já comprou (como quem paga e não avisa o agente): não retoma.
  const eleg = await dep.verificarElegibilidade({ phone, leadData: { nome: inbound.nome }, source: 'inbound_evelyn', purpose: 'followup_consulta_evelyn' });
  if (bloqueioDefinitivoSdr(eleg)) {
    await dep.safeDel(k.fila(phone));
    console.log(`[followup-evelyn] ${phone}: Hub diz ${eleg.reason} — sem retomada`);
    return { acao: 'encerrar', motivo: eleg.reason };
  }

  // O toque conta ANTES de gerar e enviar: falha não pode virar a mesma
  // tentativa a cada 10 minutos.
  const agoraIso = new Date(dep.agora()).toISOString();
  await dep.setInboundState(phone, {
    followups: (inbound.followups || 0) + 1,
    followupsTotal: (inbound.followupsTotal || 0) + 1,
    ultimoFollowupEm: agoraIso,
  });

  const r = await dep.gerarFollowup({
    historico: history, nome: inbound.nome || '', respostasPagina: inbound.respostasPagina || '',
    tipo: d.tipo, toque: d.toque, max: d.max,
    linkEnviado: inbound.linkEnviado === true, precoApresentado: inbound.precoApresentado === true,
  });
  if (!r?.ok || !r.leadMessage || r.violacao || r.handoff || r.redflag) {
    console.warn(`[followup-evelyn] ${phone}: retomada não enviada (${r?.violacao || (r?.handoff ? 'handoff' : 'geracao')})`);
    return { acao: 'falhou', motivo: r?.violacao || 'geracao' };
  }

  try {
    await dep.enviar(phone, r.leadMessage);
  } catch (err) {
    console.error(`❌ [followup-evelyn] ${phone}: envio falhou (${err.code || err.message})`);
    return { acao: 'falhou', motivo: err.code || 'envio' };
  }
  await dep.addMessage(phone, 'assistant', r.leadMessage).catch(() => {});
  await dep.setInboundState(phone, {
    mensagensDoAgente: (inbound.mensagensDoAgente || 0) + 1,
    linkEnviado: r.linkEnviado === true || inbound.linkEnviado === true,
    precoApresentado: r.precoApresentado === true || inbound.precoApresentado === true,
  });
  console.log(`📣 [followup-evelyn] ${phone}: toque ${d.toque}/${d.max} (${d.tipo}) enviado`);
  return { acao: 'enviado', tipo: d.tipo, toque: d.toque, mensagem: r.leadMessage };
}

let rodando = false;
// A fila inicial roda dentro da varredura, não na subida: o Redis conecta sob
// demanda (lazyConnect) e um comando antes do "ready" falha. Foi o que
// aconteceu no primeiro deploy (10/12/2026): "Stream isn't writeable".
let filaPreenchida = false;

/** Varre a fila. Fora do horário da equipe não faz nada. Exportada para teste. */
export async function verificarFollowupsEvelyn() {
  if (rodando || !followupLigado() || !dep.dentroDoHorario()) return [];
  rodando = true;
  const feitos = [];
  try {
    if (!filaPreenchida) {
      try {
        await dep.preencherFila();
        filaPreenchida = true;
      } catch (err) {
        console.error('[followup-evelyn] fila inicial falhou, tento na próxima varredura:', err.message);
      }
    }
    for (const chave of await dep.safeKeys('evelyn_followup:*')) {
      const phone = chave.slice('evelyn_followup:'.length);
      if (!await dep.travarAbertura(phone)) continue;
      try {
        feitos.push({ phone, ...(await processarFollowupEvelyn(phone)) });
      } catch (err) {
        console.error(`❌ [followup-evelyn] ${phone}: ${err.message}`);
      } finally {
        await dep.destravarAbertura(phone);
      }
    }
  } finally {
    rodando = false;
  }
  return feitos;
}

/**
 * Conversas abertas antes do follow-up existir não estão na fila. Uma vez só
 * (marcador no Redis), procura as do modo da Evelyn e as põe na fila; a regra
 * de cada uma decide o resto.
 */
async function preencherFilaUmaVez() {
  const r = getRedis();
  if (r.status === 'wait') await r.connect();
  if (await r.get(k.backfill)) return;
  let cur = '0'; let n = 0;
  do {
    const [c, chaves] = await r.scan(cur, 'MATCH', 'conv:*', 'COUNT', 1000);
    cur = c;
    if (!chaves.length) continue;
    const valores = await r.mget(chaves);
    for (let i = 0; i < chaves.length; i++) {
      if (!valores[i] || !valores[i].includes(MODO_CONSULTA_EVELYN)) continue;
      await r.set(k.fila(chaves[i].slice('conv:'.length)), '1', 'EX', TTL_SEG);
      n++;
    }
  } while (cur !== '0');
  await r.set(k.backfill, new Date().toISOString());
  console.log(`[followup-evelyn] fila inicial: ${n} conversa(s) do modo da Evelyn`);
}

export function startFollowupEvelynJob() {
  console.log(`⏰ Follow-up da consulta com a Evelyn: ${followupLigado() ? 'ligado' : 'DESLIGADO'}`);
  setInterval(() => verificarFollowupsEvelyn().catch(err => console.error('[followup-evelyn]', err.message)), CHECK_MS);
}
