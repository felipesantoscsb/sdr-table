// Resgate de quem respondeu a página de perguntas da bio e não mandou a
// mensagem no WhatsApp.
//
// A página (/comece no aquisicao-table) abre o WhatsApp com a mensagem pronta,
// mas quem envia é a lead. Parte delas abre, fica com vergonha ou é
// interrompida, e não envia. Por isso a página pede também o WhatsApp dela e,
// no clique, manda as respostas para cá (/webhook/inbound/pagina).
//
// Aqui elas ficam PENDENTES. Se a mensagem chegar, iniciarInbound limpa a
// pendência e a conversa segue como sempre. Se não chegar em
// INBOUND_PAGINA_RESGATE_MIN minutos, o agente chama primeiro, pelo número do
// inbound, com as respostas que ela deixou. Contato iniciado por nós: só na
// janela da equipe (dentroDoHorario), igual ao resto do que o SDR inicia.
//
// INBOUND_PAGINA_RESGATE=false desliga o disparo sem deploy (a pendência ainda
// é gravada, para não perder o dado).

import { createHash } from 'node:crypto';
import { safeGet, safeSet, safeDel, safeKeys } from '../redis.js';
import { normalizePhone, temConversaInbound, isBlocked } from '../conversation/store.js';
import { dentroDoHorario } from '../horario.js';
import { travarAbertura, destravarAbertura } from './guardas.js';
import { extrairRespostasDaPagina, detectarEntrada } from './entry.js';

const TTL_SEG = 48 * 60 * 60;
const VENCIDA_MS = 24 * 60 * 60 * 1000;   // resgate com mais de um dia vira mensagem fora de contexto
const CHECK_MS = 60 * 1000;

export function minutosParaResgate(env = process.env) {
  const n = Number(env.INBOUND_PAGINA_RESGATE_MIN);
  return Number.isFinite(n) && n > 0 ? n : 15;
}
export function resgateLigado(env = process.env) {
  return env.INBOUND_PAGINA_RESGATE !== 'false';
}

const k = {
  pendente: (phone) => `inbound_pagina:${phone}`,
  texto: (mensagem) => `inbound_pagina_texto:${hashTexto(mensagem)}`,
};

// O texto identifica a lead quando ela escreve de outro número que não o que
// digitou na página. Espaços e caixa não contam: o WhatsApp mexe nisso.
function hashTexto(mensagem) {
  const limpo = String(mensagem || '').toLowerCase().replace(/\s+/g, ' ').trim();
  return createHash('sha1').update(limpo).digest('hex').slice(0, 20);
}

// iniciarInbound vem por import dinâmico: handler.js importa este módulo, e o
// ciclo estático deixaria um dos dois indefinido na carga.
const producao = {
  safeGet, safeSet, safeDel, safeKeys, temConversaInbound, isBlocked, dentroDoHorario,
  travarAbertura, destravarAbertura,
  iniciarInbound: async (args) => (await import('./handler.js')).iniciarInbound(args),
  agora: () => Date.now(),
};
let dep = { ...producao };
export function setPaginaResgateTestDependencies(overrides = {}) { dep = { ...producao, ...overrides }; }
export function resetPaginaResgateTestDependencies() { dep = { ...producao }; }

/** Grava a pendência. Devolve quando o resgate dispara, ou por que não. */
export async function registrarPaginaPendente({ telefone, mensagem }) {
  const phone = normalizePhone(telefone || '');
  if (!phone || phone.length < 12) return { ok: false, motivo: 'telefone_invalido' };
  if (!extrairRespostasDaPagina(mensagem)) return { ok: false, motivo: 'mensagem_sem_respostas' };
  // A página vale para bio, site e blog (/comece?de=): a origem é a da frase,
  // igual a quando a mensagem chega pelo WhatsApp.
  const entrada = detectarEntrada({}, mensagem);
  if (!entrada.match) return { ok: false, motivo: 'mensagem_sem_frase' };
  if (await dep.isBlocked(phone)) return { ok: false, motivo: 'bloqueado' };
  // Já conversando: a mensagem chegou antes do POST, ou ela é de conversa viva.
  if (await dep.temConversaInbound(phone)) return { ok: true, agendado: false, motivo: 'conversa_existente' };

  const fireAt = dep.agora() + minutosParaResgate() * 60 * 1000;
  await dep.safeSet(k.pendente(phone), JSON.stringify({ phone, mensagem, origem: entrada.origem, fire_at: fireAt, criado_em: dep.agora() }), 'EX', TTL_SEG);
  await dep.safeSet(k.texto(mensagem), phone, 'EX', TTL_SEG);
  console.log(`🕒 [pagina-resgate] pendente ${phone}, resgate às ${new Date(fireAt).toISOString()}`);
  return { ok: true, agendado: true, fire_at: fireAt };
}

/** A mensagem chegou: tira da fila o número que escreveu e o que digitou na página. */
export async function limparPaginaPendente(phoneRaw, mensagem = '') {
  const phone = normalizePhone(phoneRaw || '');
  if (phone) await dep.safeDel(k.pendente(phone));
  if (!mensagem) return;
  const chaveTexto = k.texto(mensagem);
  const digitado = await dep.safeGet(chaveTexto);
  if (digitado && digitado !== phone) {
    await dep.safeDel(k.pendente(digitado));
    console.log(`[pagina-resgate] ${digitado} escreveu de outro número (${phone}) — resgate cancelado`);
  }
  await dep.safeDel(chaveTexto);
}

let rodando = false;

/** Varre as pendências vencidas. Exportada para teste. */
export async function verificarResgates() {
  if (rodando) return;
  rodando = true;
  try {
    const chaves = await dep.safeKeys('inbound_pagina:*');
    for (const chave of chaves) {
      const raw = await dep.safeGet(chave);
      if (!raw) continue;
      let p;
      try { p = JSON.parse(raw); } catch { await dep.safeDel(chave); continue; }

      const agora = dep.agora();
      if (!p.fire_at || p.fire_at > agora) continue;
      if (await dep.temConversaInbound(p.phone)) { await dep.safeDel(chave); continue; }
      if (agora - p.fire_at > VENCIDA_MS) {
        await dep.safeDel(chave);
        console.warn(`🗑️ [pagina-resgate] ${p.phone} vencido há mais de um dia — descartado sem enviar`);
        continue;
      }
      if (!resgateLigado() || !dep.dentroDoHorario()) continue;

      // Mesma trava da abertura normal: se a mensagem dela chegar agora, só
      // um dos dois abre a conversa.
      if (!await dep.travarAbertura(p.phone)) continue;
      try {
        // Sai da fila ANTES de enviar: falha no envio não pode virar a mesma
        // mensagem a cada minuto.
        await dep.safeDel(chave);
        const r = await dep.iniciarInbound({
          phone: p.phone, origem: p.origem || 'bio', ctwa: null,
          mensagemOriginal: p.mensagem, resgatePagina: true,
        });
        console.log(`📣 [pagina-resgate] ${p.phone}: ${r?.ok ? 'agente chamou' : `não enviado (${r?.motivo})`}`);
      } catch (err) {
        console.error(`❌ [pagina-resgate] ${p.phone}: ${err.message}`);
      } finally {
        await dep.destravarAbertura(p.phone);
      }
    }
  } finally {
    rodando = false;
  }
}

export function startPaginaResgateJob() {
  console.log(`⏰ Resgate da página da bio: ${resgateLigado() ? `${minutosParaResgate()} min` : 'DESLIGADO'}`);
  setInterval(() => verificarResgates().catch(err => console.error('[pagina-resgate]', err.message)), CHECK_MS);
}

/** POST /webhook/inbound/pagina — chamado pelo aquisicao-table no clique. */
export async function handlePaginaBio(req, res) {
  const recebido = req.headers['x-webhook-secret'] || req.body?.secret;
  if (!process.env.WEBHOOK_SECRET || recebido !== process.env.WEBHOOK_SECRET) {
    return res.status(401).json({ ok: false, error: 'Não autorizado' });
  }
  try {
    const r = await registrarPaginaPendente({ telefone: req.body?.telefone, mensagem: req.body?.mensagem });
    res.status(r.ok ? 200 : 400).json(r);
  } catch (err) {
    console.error('[pagina-resgate] registro falhou:', err.message);
    res.status(500).json({ ok: false, error: 'falha_interna' });
  }
}
