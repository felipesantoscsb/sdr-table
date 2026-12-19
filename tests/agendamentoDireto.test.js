// Agendamento direto: a conversa (oferta → escolha → reserva; confirmação da
// véspera → confirmou / remarcar / cancelou; e tudo o que cai numa pessoa).
//
// Parte 1: fluxos com dependências trocadas (Hub, envio, estado, modelo).
// Parte 2: ponta a ponta pelos webhooks de verdade (inbound e SDR), com Redis
// falso (RESP) e HTTP interceptado em axios.defaults.adapter. Só o modelo
// (classificador) é trocado.

import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';

// ─── Redis falso (RESP mínimo) ──────────────────────────────────────────────
const db = new Map();
function globParaRegex(g) {
  return new RegExp('^' + g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
}
function resp(v) {
  if (v === null || v === undefined) return '$-1\r\n';
  if (typeof v === 'number') return `:${v}\r\n`;
  if (Array.isArray(v)) return `*${v.length}\r\n` + v.map(resp).join('');
  if (v === 'OK') return '+OK\r\n';
  const s = String(v);
  return `$${Buffer.byteLength(s)}\r\n${s}\r\n`;
}
function executar([cmd, ...a]) {
  switch (String(cmd).toUpperCase()) {
    case 'GET': return db.has(a[0]) ? db.get(a[0]) : null;
    case 'SET': {
      if (a.map(x => String(x).toUpperCase()).includes('NX') && db.has(a[0])) return null;
      db.set(a[0], a[1]); return 'OK';
    }
    case 'DEL': { let n = 0; for (const k of a) if (db.delete(k)) n++; return n; }
    case 'KEYS': { const re = globParaRegex(a[0]); return [...db.keys()].filter(k => re.test(k)); }
    case 'INCR': { const n = Number(db.get(a[0]) || 0) + 1; db.set(a[0], String(n)); return n; }
    case 'EXPIRE': return 1;
    case 'RPUSH': { const l = JSON.parse(db.get(a[0]) || '[]'); l.push(a[1]); db.set(a[0], JSON.stringify(l)); return l.length; }
    case 'LRANGE': return JSON.parse(db.get(a[0]) || '[]');
    case 'INFO': return '# Server\r\nredis_version:7.0.0\r\nloading:0\r\n';
    default: return 'OK';
  }
}
function parse(buf) {
  const cmds = []; let i = 0;
  while (i < buf.length) {
    if (buf[i] !== 42) break; // '*'
    let fim = buf.indexOf('\r\n', i); if (fim < 0) break;
    const n = Number(buf.slice(i + 1, fim)); let j = fim + 2; const args = [];
    for (let k = 0; k < n; k++) {
      fim = buf.indexOf('\r\n', j); if (fim < 0) return { cmds, resto: buf.slice(i) };
      const len = Number(buf.slice(j + 1, fim));
      if (buf.length < fim + 2 + len + 2) return { cmds, resto: buf.slice(i) };
      args.push(buf.slice(fim + 2, fim + 2 + len).toString()); j = fim + 2 + len + 2;
    }
    cmds.push(args); i = j;
  }
  return { cmds, resto: buf.slice(i) };
}
const redisFalso = net.createServer(sock => {
  let buf = Buffer.alloc(0);
  sock.on('data', d => {
    buf = Buffer.concat([buf, d]);
    const { cmds, resto } = parse(buf); buf = resto;
    for (const c of cmds) sock.write(resp(executar(c)));
  });
});
await new Promise(r => redisFalso.listen(0, '127.0.0.1', r));


process.env.REDIS_URL = `redis://127.0.0.1:${redisFalso.address().port}`;
process.env.ANTHROPIC_API_KEY ||= 'test';
process.env.ZAPI_INSTANCE_ID = 'karina';
process.env.ZAPI_TOKEN = 'test';
process.env.ZAPI_CLIENT_TOKEN = 'test';
process.env.ZAPI_INBOUND_INSTANCE_ID = 'inbound';
process.env.ZAPI_INBOUND_TOKEN = 'test';
process.env.ZAPI_INBOUND_CLIENT_TOKEN = 'test';
process.env.SDR_PHONE = '5511977130088';
process.env.WEBHOOK_SECRET ||= 'test';
process.env.HUB_WEBHOOK_SECRET = 'test';
process.env.AGENDAMENTO_DIRETO = 'true';

const setTimeoutOriginal = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...rest) => setTimeoutOriginal(fn, ms >= 5000 ? 0 : ms, ...rest);

// ─── HTTP: Z-API das duas instâncias e o Hub ────────────────────────────────
const axios = (await import('axios')).default;
const chamadas = [];
let hubResponde = () => ({ ok: true });
axios.defaults.adapter = async (cfg) => {
  let data = cfg.data;
  try { data = typeof data === 'string' ? JSON.parse(data) : data; } catch {}
  const url = /^https?:/.test(cfg.url) ? cfg.url : `${cfg.baseURL || ''}${cfg.url}`;
  chamadas.push({ url, data });
  if (url.includes('/agendamento-direto/')) {
    const caminho = url.split('/agendamento-direto/')[1];
    const r = hubResponde(caminho, data) || { ok: true };
    const status = r.__status || 200;
    if (status !== 200) {
      const err = new Error(`Request failed with status code ${status}`);
      err.response = { status, data: r };
      throw err;
    }
    return { data: r, status: 200, statusText: 'OK', headers: {}, config: cfg };
  }
  const corpo = /contact-check/i.test(url) ? { allowed: true } : { ok: true };
  return { data: corpo, status: 200, statusText: 'OK', headers: {}, config: cfg };
};

const { getRedis } = await import('../src/redis.js');
const conn = getRedis();
await conn.connect();
await new Promise(r => (conn.status === 'ready' ? r() : conn.once('ready', r)));

const ag = await import('../src/agendamento/conversa.js');
const T = await import('../src/agendamento/textos.js');
const store = await import('../src/conversation/store.js');
const { handleZapiInbound } = await import('../src/webhook/zapiInboundHandler.js');
const { handleZapiMessage } = await import('../src/webhook/zapiHandler.js');

test.after(() => { conn.disconnect(); redisFalso.close(); });

const brt = (ymd, hm) => new Date(`${ymd}T${hm}:00-03:00`).toISOString();
const A = brt('2026-12-16', '14:00');
const B = brt('2026-12-17', '09:00');
const C = brt('2026-12-18', '16:00');
const D = brt('2026-12-21', '10:00');
const HOJE = new Date(brt('2026-12-15', '10:30'));
const NATAL = new Date(brt('2026-12-26', '10:30'));

// ─── Parte 1: fluxos com dependências trocadas ──────────────────────────────

function cenario({ hub = {}, classificar = async () => ({ acao: 'outro', opcao: null }), agora = HOJE, env = {} } = {}) {
  const estados = new Map();
  const enviadas = [];
  const avisos = [];
  const humanos = [];
  const hubChamadas = [];
  const eventos = [];
  const hubPadrao = {
    horarios: async () => ({ ok: true, opcoes: [A, B, C], casouOpcoes: true, nutri_whatsapp: '5511900000001' }),
    reservar: async (d) => ({ ok: true, card_id: 77, appointment_date: d.inicio, meet_link: 'https://meet.google.com/xyz' }),
    remarcar: async (d) => ({ ok: true, card_id: d.cardId, appointment_date: d.inicio, meet_link: null }),
    resposta: async () => ({ ok: true, moved: true }),
    confirmacoes: async () => ({ ok: true, confirmacoes: [] }),
    confirmacaoEnviando: async () => ({ ok: true, liberado: true }),
  };
  const hubFinal = {};
  for (const k of Object.keys(hubPadrao)) {
    hubFinal[k] = async (d) => { hubChamadas.push([k, structuredClone(d)]); return (hub[k] || hubPadrao[k])(d); };
  }
  ag.setAgendamentoTestDependencies({
    hub: hubFinal, classificar, agora: () => agora,
    env: () => ({ AGENDAMENTO_DIRETO: 'true', ...env }),
    enviar: async (canal, phone, texto) => { enviadas.push({ canal, phone, texto }); },
    avisar: async (destinos, texto) => { avisos.push({ destinos, texto }); },
    historico: async () => {},
    marcarHumano: async (phone) => { humanos.push(phone); },
    lerEstado: async (phone) => (estados.has(phone) ? structuredClone(estados.get(phone)) : null),
    salvarEstado: async (phone, e) => { estados.set(phone, structuredClone(e)); },
    apagarEstado: async (phone) => { estados.delete(phone); },
    evento: (d) => { eventos.push(d); },
    lerConfig: async () => null,
    salvarConfig: async () => {},
  });
  return { estados, enviadas, avisos, humanos, hubChamadas, eventos };
}
test.afterEach(() => ag.resetAgendamentoTestDependencies());

const P = '5511988887777';
const PREF = { dias: ['qua', 'qui', 'sex'], turnos: ['tarde'] };

test('oferta de UM horário → "pode ser" → reserva no Hub → confirmação com Meet; a Karina é informada', async () => {
  const c = cenario();
  await ag.iniciarAgendamento({ phone: P, canal: 'inbound', nome: 'Ana Souza', preferencias: PREF, dadosLead: { source: 'inbound_bio' } });
  assert.equal(c.enviadas.length, 1);
  assert.match(c.enviadas[0].texto, /^Que bom, Ana! .*\n\nA Elena tem horário \*quarta-feira, 16\/12, às 14h\*\. Pode ser\?\n\nSe não der/);
  assert.doesNotMatch(c.enviadas[0].texto, /1️⃣|2️⃣|quinta/, 'um horário só, sem lista');
  assert.deepEqual(c.estados.get(P).opcoes, [A]);
  assert.equal(c.estados.get(P).etapa, 'oferta');
  assert.deepEqual(c.hubChamadas[0], ['horarios', { preferencias: PREF, excluir: [] }]);

  const r = await ag.conduzirAgendamento({ phone: P, mensagem: 'Pode ser sim!' });
  assert.equal(r.agendou, true);
  const reserva = c.hubChamadas.find(([k]) => k === 'reservar')[1];
  assert.equal(reserva.inicio, A);
  assert.equal(reserva.canal, 'inbound');
  assert.equal(reserva.source, 'inbound_bio');
  assert.match(c.enviadas[1].texto, /Prontinho, Ana! .*quarta-feira, 16\/12, às 14h/);
  assert.match(c.enviadas[1].texto, /meet\.google\.com\/xyz/);
  assert.equal(c.estados.get(P).etapa, 'agendado');
  assert.equal(c.estados.get(P).cardId, 77);
  assert.deepEqual(c.avisos.map(a => a.destinos), [['5511977130088']], 'só a Karina, informativo');
  assert.match(c.avisos[0].texto, /Agendei/);
  assert.deepEqual(c.eventos.map(e => e.tipo), ['iniciado', 'ofertou', 'agendou']);
  const ag2 = c.eventos.at(-1);
  assert.equal(ag2.cardId, 77);
  assert.equal(ag2.canal, 'inbound');
  assert.equal(ag2.detalhe.inicio, A);
});

test('sem dia e turno: pergunta primeiro, sem olhar a agenda; a resposta vira a busca', async () => {
  const c = cenario({ hub: { horarios: async ({ preferencias }) => ({ ok: true, opcoes: [A, C], casouOpcoes: preferencias.turnos.includes('tarde') }) } });
  const r = await ag.iniciarAgendamento({ phone: P, canal: 'inbound', nome: 'Ana', preferencias: {} });
  assert.equal(r.perguntouPreferencia, true);
  assert.equal(c.hubChamadas.length, 0, 'não leu a agenda antes de saber o dia e o turno');
  assert.match(c.enviadas[0].texto, /Qual dia da semana e qual turno \(manhã, tarde ou noite\)/);
  assert.equal(c.estados.get(P).etapa, 'preferencia');

  await ag.conduzirAgendamento({ phone: P, mensagem: 'quarta ou sexta, de tarde' });
  assert.deepEqual(c.hubChamadas[0][1].preferencias, { dias: ['qua', 'sex'], turnos: ['tarde'] });
  assert.match(c.enviadas[1].texto, /^A Elena tem horário \*quarta-feira, 16\/12, às 14h\*\. Pode ser\?/);
  assert.doesNotMatch(c.enviadas[1].texto, /Que bom/, 'não repete a apresentação');
  assert.equal(c.estados.get(P).etapa, 'oferta');
  assert.equal((await ag.conduzirAgendamento({ phone: P, mensagem: 'sim' })).agendou, true);
});

test('preferência que não cabe na agenda: avisa e oferece o mais próximo', async () => {
  const c = cenario({ hub: { horarios: async () => ({ ok: true, opcoes: [A, B, C], casouOpcoes: false }) } });
  await ag.iniciarAgendamento({ phone: P, canal: 'sdr', nome: 'Ana', preferencias: { turnos: ['noite'] } });
  assert.match(c.enviadas[0].texto, /Qual dia da semana fica melhor/, 'tinha o turno, pergunta só o dia');
  await ag.conduzirAgendamento({ phone: P, mensagem: 'sábado' });
  assert.match(c.enviadas[1].texto, /^Nesse período a agenda da Elena já está cheia 😕 O horário mais próximo que ela tem é \*quarta-feira, 16\/12, às 14h\*/);
  assert.equal(c.estados.get(P).opcoes.length, 1);
});

test('resposta sem dia nem turno: pede de novo uma vez, depois oferece os próximos; "tanto faz" vai direto', async () => {
  const c = cenario();
  await ag.iniciarAgendamento({ phone: P, canal: 'inbound', nome: 'Ana' , preferencias: {} });
  await ag.conduzirAgendamento({ phone: P, mensagem: 'hmm' });
  assert.equal(c.enviadas[1].texto, T.TEXTO_PEDE_PREFERENCIA_DE_NOVO);
  await ag.conduzirAgendamento({ phone: P, mensagem: 'sei lá' });
  assert.match(c.enviadas[2].texto, /^O próximo horário da Elena é \*/);

  const c2 = cenario();
  await ag.iniciarAgendamento({ phone: P, canal: 'inbound', nome: 'Ana', preferencias: {} });
  await ag.conduzirAgendamento({ phone: P, mensagem: 'tanto faz' });
  assert.match(c2.enviadas[1].texto, /^O próximo horário da Elena é \*/);

  const c3 = cenario();
  await ag.iniciarAgendamento({ phone: P, canal: 'inbound', nome: 'Ana', preferencias: {} });
  const r = await ag.conduzirAgendamento({ phone: P, mensagem: 'antes, quanto custa?' });
  assert.equal(r.humano, true);
  assert.equal(c3.hubChamadas.length, 0);
});

test('sem nenhum horário livre: texto de agenda cheia e caso para a Karina', async () => {
  const c = cenario({ hub: { horarios: async () => ({ ok: true, opcoes: [] }) } });
  const r = await ag.iniciarAgendamento({ phone: P, canal: 'sdr', nome: 'Ana', preferencias: PREF });
  assert.equal(r.humano, true);
  assert.equal(c.enviadas[0].texto, T.TEXTO_SEM_HORARIO);
  assert.deepEqual(c.avisos[0].destinos, ['5511977130088']);
  assert.match(c.avisos[0].texto, /não tem horário livre/);
  assert.deepEqual(c.humanos, [P]);
  assert.equal(c.estados.has(P), false);
  assert.deepEqual(c.eventos.map(e => [e.tipo, e.detalhe.motivo]).at(-1), ['humano', 'sem_horario']);
});

test('no recesso o caso vai para a Elena e o Felipe, com orientação de chamar pelo WhatsApp dela', async () => {
  const c = cenario({ agora: NATAL, env: { AGENDAMENTO_ELENA_PHONE: '5511900000001' }, hub: { horarios: async () => ({ ok: true, opcoes: [] }) } });
  await ag.iniciarAgendamento({ phone: P, canal: 'inbound', nome: 'Ana', preferencias: PREF });
  assert.deepEqual(c.avisos[0].destinos, ['5511900000001', '5511918253788']);
  assert.match(c.avisos[0].texto, /Chame ela pelo seu WhatsApp/);
  assert.ok(!c.avisos[0].destinos.includes('5511977130088'), 'a Karina não recebe no recesso');
});

test('Hub fora do ar ao buscar horários: técnico, com o Felipe junto da Karina', async () => {
  const c = cenario({ hub: { horarios: async () => { throw new Error('ECONNRESET'); } } });
  await ag.iniciarAgendamento({ phone: P, canal: 'inbound', nome: 'Ana', preferencias: PREF });
  assert.deepEqual(c.avisos[0].destinos, ['5511977130088', '5511918253788']);
  assert.match(c.avisos[0].texto, /ECONNRESET/);
});

test('horário tomado entre a oferta e a escolha: pede desculpa e oferece outros', async () => {
  const c = cenario({
    hub: {
      reservar: async () => ({ ok: false, motivo: 'horario_indisponivel' }),
      horarios: async ({ excluir }) => ({ ok: true, opcoes: excluir.length ? [C, D] : [A, B, C] }),
    },
  });
  await ag.iniciarAgendamento({ phone: P, canal: 'inbound', nome: 'Ana', preferencias: PREF });
  const r = await ag.conduzirAgendamento({ phone: P, mensagem: '1' });
  assert.equal(r.reofertou, true);
  assert.match(c.enviadas[1].texto, /acabou de ser preenchido.*Pode ser\?/);
  assert.deepEqual(c.estados.get(P).opcoes, [C]);
  assert.deepEqual(c.hubChamadas.filter(([k]) => k === 'horarios')[1][1].excluir, [A]);
});

test('"não dá": outro horário sem repetir; na 4ª recusa, passa para uma pessoa', async () => {
  let rodada = 0;
  const lotes = [[A, B, C], [D], [brt('2026-12-22', '10:00')], [brt('2026-12-22', '11:00')]];
  const c = cenario({
    hub: { horarios: async () => ({ ok: true, opcoes: lotes[rodada++] || [] }) },
    classificar: async () => ({ acao: 'outros_horarios', opcao: null }),
  });
  await ag.iniciarAgendamento({ phone: P, canal: 'inbound', nome: 'Ana', preferencias: PREF });
  await ag.conduzirAgendamento({ phone: P, mensagem: 'esse não dá' });
  assert.deepEqual(c.hubChamadas.filter(([k]) => k === 'horarios')[1][1].excluir, [A], 'só o que foi mostrado');
  assert.match(c.enviadas[1].texto, /^Claro! Então que tal \*segunda-feira, 21\/12, às 10h\*\?/);
  await ag.conduzirAgendamento({ phone: P, mensagem: 'também não' });
  await ag.conduzirAgendamento({ phone: P, mensagem: 'não rola' });
  const r = await ag.conduzirAgendamento({ phone: P, mensagem: 'não consigo nenhum' });
  assert.equal(r.humano, true);
  assert.match(c.avisos.at(-1).texto, /Nenhum horário da Elena serviu/);
});

test('resposta confusa: pede o número uma vez; pergunta vai direto para uma pessoa', async () => {
  const c = cenario({ classificar: async ({ mensagem }) => ({ acao: /quanto/.test(mensagem) ? 'pergunta' : 'outro', opcao: null }) });
  await ag.iniciarAgendamento({ phone: P, canal: 'inbound', nome: 'Ana', preferencias: PREF });
  const r1 = await ag.conduzirAgendamento({ phone: P, mensagem: 'hmm deixa eu ver' });
  assert.equal(r1.pediuNumero, true);
  assert.match(c.enviadas[1].texto, /posso deixar sua pré-consulta para \*quarta-feira, 16\/12, às 14h\*\? Me responde com sim ou não/);
  const r2 = await ag.conduzirAgendamento({ phone: P, mensagem: 'quanto custa?' });
  assert.equal(r2.humano, true);
  assert.equal(c.enviadas.at(-1).texto, T.TEXTO_PASSA_EQUIPE);
  assert.match(c.avisos.at(-1).texto, /pergunta/);
  assert.match(c.avisos.at(-1).texto, /quanto custa/);
});

test('Hub recusa a reserva por motivo inesperado: a lead não fica achando que marcou', async () => {
  const c = cenario({ hub: { reservar: async () => ({ ok: false, motivo: 'nutri_nao_encontrada' }) } });
  await ag.iniciarAgendamento({ phone: P, canal: 'inbound', nome: 'Ana', preferencias: PREF });
  await ag.conduzirAgendamento({ phone: P, mensagem: 'ok' });
  assert.equal(c.enviadas.at(-1).texto, T.TEXTO_FALHA);
  assert.ok(c.avisos.at(-1).destinos.includes('5511918253788'));
  assert.equal(c.estados.has(P), false);
});

test('lead que já tem pré-consulta futura: avisa o horário existente, sem duplicar', async () => {
  const c = cenario({ hub: { reservar: async () => ({ ok: false, motivo: 'ja_agendada', card_id: 9, appointment_date: D }) } });
  await ag.iniciarAgendamento({ phone: P, canal: 'inbound', nome: 'Ana', preferencias: PREF });
  await ag.conduzirAgendamento({ phone: P, mensagem: '1' });
  assert.match(c.enviadas.at(-1).texto, /já tem uma pré-consulta marcada para segunda-feira, 21\/12, às 10h/);
  assert.equal(c.estados.get(P).cardId, 9);
});

test('véspera: varredura manda uma vez, com jornada; espera a jornada até as 16h', async () => {
  const lista = [
    { card_id: 1, phone: '5511911110001', nome: 'Bia', appointment_date: A, jornada_url: 'https://crm.tableclinic.com.br/jornada/bia', meet_link: null, canal: 'sdr' },
    { card_id: 2, phone: '5511911110002', nome: 'Cris', appointment_date: A, jornada_url: null, meet_link: null, canal: 'inbound' },
  ];
  const travados = new Set();
  const c = cenario({
    hub: {
      confirmacoes: async () => ({ ok: true, confirmacoes: lista }),
      confirmacaoEnviando: async ({ cardId }) => ({ ok: true, liberado: !travados.has(cardId) && !!travados.add(cardId) }),
    },
  });
  const r = await ag.varrerConfirmacoes();
  assert.deepEqual(r.enviadas, [1], 'sem jornada antes das 16h, espera');
  assert.equal(c.enviadas[0].canal, 'sdr');
  assert.match(c.enviadas[0].texto, /amanhã, quarta-feira \(16\/12\), às 14h/);
  assert.match(c.enviadas[0].texto, /jornada\/bia/);
  assert.match(c.enviadas[0].texto, /Quem vai entrar em contato com você é a Elena, nutricionista da Table Clinic/);
  assert.equal(c.estados.get('5511911110001').etapa, 'confirmacao');
  assert.deepEqual((await ag.varrerConfirmacoes()).enviadas, [], 'a trava do Hub impede a segunda');
});

test('véspera: fora da janela ou antes das 10h não roda; flag de confirmação desliga', async () => {
  cenario({ agora: new Date(brt('2026-12-15', '09:30')) });
  assert.equal((await ag.varrerConfirmacoes()).motivo, 'fora_do_horario');
  cenario({ agora: new Date(brt('2026-12-15', '20:30')) });
  assert.equal((await ag.varrerConfirmacoes()).motivo, 'fora_do_horario');
  cenario({ env: { AGENDAMENTO_CONFIRMACAO: 'false' } });
  assert.equal((await ag.varrerConfirmacoes()).motivo, 'desligada');
});

test('véspera: "sim" confirma no Hub sem modelo; "obrigada" depois não gera resposta', async () => {
  let modelo = 0;
  const c = cenario({ classificar: async () => { modelo++; return { acao: 'agradecimento', opcao: null }; } });
  c.estados.set(P, { etapa: 'confirmacao', canal: 'sdr', nome: 'Ana', cardId: 5, inicio: A, opcoes: [], oferecidos: [] });
  const r = await ag.conduzirAgendamento({ phone: P, mensagem: 'Sim, confirmo!' });
  assert.equal(r.confirmou, true);
  assert.equal(modelo, 0);
  assert.deepEqual(c.hubChamadas.at(-1), ['resposta', { cardId: 5, phone: P, resposta: 'confirmou' }]);
  assert.match(c.enviadas[0].texto, /confirmado! A Elena te espera às 14h/);
  const r2 = await ag.conduzirAgendamento({ phone: P, mensagem: 'obrigada!' });
  assert.equal(r2.silencio, true);
  assert.equal(c.enviadas.length, 1);
});

test('véspera: quer remarcar → card em Reagendar → novos horários → escolhe → remarcado', async () => {
  const c = cenario({
    classificar: async ({ etapa, mensagem }) => (etapa === 'confirmacao' ? { acao: 'remarcar', opcao: null }
      : /outro dia/.test(mensagem) ? { acao: 'outros_horarios', opcao: null } : { acao: 'outro', opcao: null }),
    hub: { horarios: async ({ excluir }) => ({ ok: true, opcoes: [C, D].filter(x => !excluir.includes(x)) }) },
  });
  c.estados.set(P, { etapa: 'confirmacao', canal: 'inbound', nome: 'Ana', cardId: 5, inicio: A, opcoes: [], oferecidos: [] });
  await ag.conduzirAgendamento({ phone: P, mensagem: 'não vou conseguir amanhã, dá pra trocar?' });
  assert.deepEqual(c.hubChamadas.find(([k]) => k === 'resposta')[1], { cardId: 5, phone: P, resposta: 'remarcar' });
  assert.deepEqual(c.hubChamadas.find(([k]) => k === 'horarios')[1].excluir, [A]);
  assert.match(c.enviadas[0].texto, /a gente remarca! A Elena tem \*/);
  assert.equal(c.estados.get(P).etapa, 'remarcacao');
  await ag.conduzirAgendamento({ phone: P, mensagem: 'não, outro dia' });
  await ag.conduzirAgendamento({ phone: P, mensagem: 'fechado' });
  assert.deepEqual(c.hubChamadas.find(([k]) => k === 'remarcar')[1], { cardId: 5, phone: P, inicio: D });
  assert.match(c.enviadas.at(-1).texto, /ficou para \*segunda-feira, 21\/12, às 10h\*/);
  assert.match(c.avisos.at(-1).texto, /Remarquei/);
});

test('véspera: cancelou → card em Cancelada, despedida, estado limpo', async () => {
  const c = cenario({ classificar: async () => ({ acao: 'cancelou', opcao: null }) });
  c.estados.set(P, { etapa: 'confirmacao', canal: 'sdr', nome: 'Ana', cardId: 5, inicio: A, opcoes: [], oferecidos: [] });
  const r = await ag.conduzirAgendamento({ phone: P, mensagem: 'não vou mais, pode cancelar' });
  assert.equal(r.cancelou, true);
  assert.deepEqual(c.hubChamadas.at(-1), ['resposta', { cardId: 5, phone: P, resposta: 'cancelou' }]);
  assert.match(c.enviadas[0].texto, /cancelei por aqui/);
  assert.equal(c.estados.has(P), false);
});

test('flag desligada: nenhuma conversa é capturada', async () => {
  const c = cenario({ env: { AGENDAMENTO_DIRETO: 'false' } });
  c.estados.set(P, { etapa: 'oferta', canal: 'inbound', opcoes: [A] });
  assert.equal(await ag.temAgendamento(P), false);
});

// ─── Parte 2: ponta a ponta pelos webhooks ──────────────────────────────────

let seq = 0;
const res = { status: () => res, json: () => res };
const chegaInbound = (phone, texto) => handleZapiInbound({ body: { type: 'ReceivedCallback', phone, messageId: `i${++seq}`, text: { message: texto } } }, res);
const chegaSdr = (phone, texto) => handleZapiMessage({ body: { type: 'ReceivedCallback', phone, messageId: `s${++seq}`, text: { message: texto } } }, res);
const enviadasPara = (instancia, phone) => chamadas
  .filter(c => c.url.includes(`/instances/${instancia}/`) && c.url.endsWith('/send-text'))
  .filter(c => !phone || c.data?.phone === phone);
const aguardar = async (cond, ms = 4000) => {
  const ate = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > ate) throw new Error('tempo esgotado');
    await new Promise(r => setTimeoutOriginal(r, 10));
  }
};

test('ponta a ponta no inbound: lead em conversa recebe a oferta, responde "1" e é agendada', async () => {
  const phone = '5511944443333';
  ag.setAgendamentoTestDependencies({ agora: () => HOJE });
  hubResponde = (caminho, d) => {
    if (caminho === 'horarios') return { ok: true, opcoes: [A, B], casouOpcoes: true, nutri_whatsapp: '5511900000001' };
    if (caminho === 'reservar') return { ok: true, card_id: 321, appointment_date: d.inicio, meet_link: 'https://meet.google.com/e2e' };
    return { ok: true };
  };
  await store.setInboundMode(phone, { nome: 'Lia', whatsapp: phone, origem: 'bio' });
  await store.setHandedOff(phone).catch(() => {});
  await ag.iniciarAgendamento({ phone, canal: 'inbound', nome: 'Lia', preferencias: PREF, dadosLead: { source: 'inbound_bio' } });
  assert.equal(enviadasPara('inbound', phone).length, 1);
  assert.ok(await ag.temAgendamento(phone));

  // Mesmo em handoff antigo, a resposta vai para o agendamento, não para o repasse.
  await chegaInbound(phone, '1');
  await aguardar(() => enviadasPara('inbound', phone).length === 2);
  const reserva = chamadas.find(c => c.url.endsWith('/agendamento-direto/reservar'));
  assert.equal(reserva.data.inicio, A);
  assert.equal(reserva.data.canal, 'inbound');
  assert.equal(reserva.data.phone, phone);
  assert.match(enviadasPara('inbound', phone)[1].data.message, /meet\.google\.com\/e2e/);
  assert.ok(!chamadas.some(c => /zapi\/ops/.test(c.url) && c.data?.phone === phone), 'nada foi repassado ao Hub');
  await aguardar(() => enviadasPara('karina', '5511977130088').some(c => /Agendei/.test(c.data.message)));
  const hist = await store.getHistory(phone);
  assert.ok(hist.some(m => m.role === 'user' && m.content === '1'));
});

test('ponta a ponta no número do SDR: confirmação da véspera para quem a Karina agendou e "sim"', async () => {
  const phone = '5511922221111';
  ag.setAgendamentoTestDependencies({ agora: () => HOJE });
  hubResponde = (caminho) => {
    if (caminho === 'confirmacoes') return { ok: true, confirmacoes: [{ card_id: 55, phone, nome: 'Rita', appointment_date: A, jornada_url: 'https://crm.tableclinic.com.br/jornada/rita', meet_link: null, canal: 'sdr' }] };
    if (caminho === 'confirmacao-enviando') return { ok: true, liberado: true };
    if (caminho === 'resposta') return { ok: true, moved: true, stage: 'Confirmada' };
    return { ok: true };
  };
  const r = await ag.varrerConfirmacoes();
  assert.deepEqual(r.enviadas, [55]);
  assert.match(enviadasPara('karina', phone)[0].data.message, /jornada\/rita/);
  assert.equal(await store.isActiveLead(phone), false, 'não é lead ativa do agente');

  await chegaSdr(phone, 'sim');
  await aguardar(() => enviadasPara('karina', phone).length === 2);
  const resp = chamadas.find(c => c.url.endsWith('/agendamento-direto/resposta'));
  assert.deepEqual(resp.data, { card_id: 55, phone, resposta: 'confirmou' });
  assert.match(enviadasPara('karina', phone)[1].data.message, /confirmado/);
});

test('compradora do PR: o Hub aciona, o agente se apresenta, pergunta o dia e marca; fora da janela adia', async () => {
  const { handleIniciarAgendamento } = await import('../src/agendamento/webhook.js');
  const phone = '5511933332222';
  const resposta = () => { const r = { code: 200, body: null }; r.status = (c) => { r.code = c; return r; }; r.json = (b) => { r.body = b; return r; }; return r; };
  hubResponde = (caminho, d) => {
    if (caminho === 'horarios') return { ok: true, opcoes: [A, B, C], casouOpcoes: true };
    if (caminho === 'reservar') return { ok: true, card_id: 900, appointment_date: d.inicio, meet_link: null };
    return { ok: true };
  };
  const req = { headers: { 'x-webhook-secret': process.env.WEBHOOK_SECRET }, body: { phone, nome: 'Paula Lima', horario: 'Tarde', abertura: 'pr', source: 'pr_formulario' } };

  ag.setAgendamentoTestDependencies({ agora: () => new Date(brt('2026-12-19', '21:10')) });
  let r = resposta(); await handleIniciarAgendamento(req, r);
  assert.deepEqual(r.body, { ok: false, motivo: 'fora_da_janela' });
  assert.equal(enviadasPara('karina', phone).length, 0);

  ag.setAgendamentoTestDependencies({ agora: () => new Date(brt('2026-12-19', '10:10')) });
  r = resposta(); await handleIniciarAgendamento({ ...req, headers: {} }, r);
  assert.equal(r.code, 401);
  r = resposta(); await handleIniciarAgendamento(req, r);
  assert.equal(r.body.iniciado, true);
  const abertura = enviadasPara('karina', phone)[0].data.message;
  assert.match(abertura, /^Oi, Paula! Tudo bem\? Aqui é da Table Clinic 🌿 Recebemos o seu formulário do Protocolo Raiz/);
  assert.match(abertura, /Qual dia da semana fica melhor pra você\?$/, 'o turno veio do formulário');
  r = resposta(); await handleIniciarAgendamento(req, r);
  assert.deepEqual(r.body, { ok: true, ja: true }, 'repetir não manda de novo');
  assert.equal(enviadasPara('karina', phone).length, 1);

  await chegaSdr(phone, 'quarta');
  await aguardar(() => enviadasPara('karina', phone).length === 2);
  const busca = chamadas.filter(c => c.url.endsWith('/agendamento-direto/horarios')).at(-1);
  assert.deepEqual(busca.data.preferencias, { dias: ['qua'], turnos: ['tarde'] });
  await chegaSdr(phone, '1');
  await aguardar(() => enviadasPara('karina', phone).length === 3);
  const reserva = chamadas.filter(c => c.url.endsWith('/agendamento-direto/reservar')).at(-1);
  assert.equal(reserva.data.phone, phone);
  assert.equal(reserva.data.inicio, A);
  assert.equal(reserva.data.canal, 'sdr');
  assert.match(enviadasPara('karina', phone)[2].data.message, /^Prontinho, Paula!/);
});

test('recusa dizendo quando pode: a próxima busca usa esse dia e turno', async () => {
  const c = cenario({
    classificar: async ({ mensagem }) => (/quinta/.test(mensagem)
      ? { acao: 'outros_horarios', opcao: null, dias: ['qui'], turnos: ['manha'] }
      : { acao: 'outro', opcao: null }),
    hub: { horarios: async ({ preferencias }) => ({ ok: true, opcoes: preferencias.dias.includes('qui') ? [B] : [A], casouOpcoes: true }) },
  });
  await ag.iniciarAgendamento({ phone: P, canal: 'sdr', nome: 'Ana', preferencias: { dias: ['qua'], turnos: ['tarde'] } });
  await ag.conduzirAgendamento({ phone: P, mensagem: 'quarta não posso, só quinta de manhã' });
  const busca = c.hubChamadas.filter(([k]) => k === 'horarios')[1][1];
  assert.deepEqual(busca.preferencias, { dias: ['qui'], turnos: ['manha'] });
  assert.deepEqual(busca.excluir, [A]);
  assert.match(c.enviadas[1].texto, /^A Elena tem horário \*quinta-feira, 17\/12, às 9h\*\. Pode ser\?/);
  assert.equal((await ag.conduzirAgendamento({ phone: P, mensagem: 'perfeito' })).agendou, true);
  assert.equal(c.hubChamadas.find(([k]) => k === 'reservar')[1].inicio, B);
});
