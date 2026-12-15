// Ruptura no número oficial (15/12/2026): o mesmo cérebro do modo ruptura,
// resposta pelo Hub. Redis e HTTP falsos, sem LLM.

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

// ─── Ambiente ───────────────────────────────────────────────────────────────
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

// O "digitando..." do inbound espera 8 a 45 s por mensagem. No teste, espera
// longa vira imediata; os timers curtos (ioredis) seguem iguais.
const setTimeoutOriginal = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...rest) => setTimeoutOriginal(fn, ms >= 5000 ? 0 : ms, ...rest);

// HTTP de tudo (Z-API das duas instâncias, Hub) passa por aqui. O check de
// contato do Hub responde "paciente" para os números de VINCULO.
const VINCULO = {
  '5511900000271': { allowed: false, reason: 'patient', patient: { id: 1, name: 'X', clinical_status: 'inativo' } },
  '5511900000272': { allowed: false, reason: 'patient', patient: { id: 2, name: 'Y', clinical_status: 'ativo' } },
  '5511900000273': { allowed: false, reason: 'converted_or_won' },
};
const axios = (await import('axios')).default;
const chamadas = [];
axios.defaults.adapter = async (cfg) => {
  let data = cfg.data;
  try { data = typeof data === 'string' ? JSON.parse(data) : data; } catch {}
  const url = /^https?:/.test(cfg.url) ? cfg.url : `${cfg.baseURL || ''}${cfg.url}`;
  chamadas.push({ url, data });
  let corpo = { ok: true };
  if (/contact-check/.test(url)) corpo = VINCULO[data?.phone] || { allowed: true, reason: null };
  return { data: corpo, status: 200, statusText: 'OK', headers: {}, config: cfg };
};

const { getRedis } = await import('../src/redis.js');
const conn = getRedis();
await conn.connect();
await new Promise(r => (conn.status === 'ready' ? r() : conn.once('ready', r)));


const of = await import('../src/inbound/rupturaOficial.js');
const rup = await import('../src/inbound/ruptura.js');

test.after(async () => {
  conn.disconnect();
  redisFalso.close();
});

const resposta = (o) => JSON.stringify({
  leadMessage: '', nome: '', etapa: 'oferta', handoff: false, handoffMotivo: '',
  redflag: false, redflagMotivo: '', sdrBriefing: '', ...o,
});

// Respostas reais de 10 a 15/12/2026, com os nomes trocados.
const BOTS = [
  'Fulana de Tal agradece o seu contato. Como posso te ajudar?',
  'Agradeço seu contato. \nComo posso ajudar?\nEstarei entrando em contato em breve.',
  'Olá, no momento não estou disponível, mas fique tranquilo (a) que retornarei a sua mensagem assim que possível. Obrigada pela compreensão!',
  'Olá! Tudo bem? ☺️\nQue bom receber o teu contato, seja muito bem-vinda(o) ao nosso estúdio de Pilates!\n\nEssa é uma mensagem automática.',
  'Olá! Como vai?\nMe chamo Fulana, sou fonoaudióloga!\n\n_*Escolha a opção de atendimento que mais combinar:*_\n\n*1)* Fono para Bebês\n*2)* Orientação',
  'Olá, sou a Bia assistente da Fulana, Terapeuta.\n\nQualquer dúvida pode falar comigo.\n\nValor da sessão é de 150,00\nO pacote com 4 sessões, valor promocional é de 480,00',
  '✨ Bem-vinda à Fulana Estética.\n\n🕘 Atendimento:\nSegunda a sexta: 9h às 18h\n\nMensagens recebidas fora desse horário serão respondidas assim que eu estiver disponível.',
  'Olá! Seja muito bem-vindo(a)! 🌸\n\nQue bom ter você por aqui. Este é um espaço seguro de escuta.\n\nComo posso te ajudar hoje? Assim que possível, te respondo com toda a atenção que você merece!',
];
const PESSOAS = ['O que é Table Clinic?', 'Quero Reagendar', '?', '🩷🩷🩷🩷', 'Sds de Vcs ❤️❤️', 'Olá, boa noite ! Tudo bem?',
  'Nao recebi sobre agendamento', 'como posso pagar?', 'Eu já pedi mil vezes ajuda para entrar no que eu paguei, mas ninguém me ajudou'];

test('resposta automática de outra empresa é reconhecida; pessoa não', () => {
  for (const t of BOTS) assert.equal(of.ehRespostaAutomatica(t), true, t.slice(0, 50));
  for (const t of PESSOAS) assert.equal(of.ehRespostaAutomatica(t), false, t);
});

test('cirurgia, doença e luto: só acolhimento', () => {
  assert.equal(of.assuntoSensivel('Vou passar por um procedimento cirúrgico amanhã\nAssim que eu me recuperar'), 'cirurgia');
  assert.equal(of.assuntoSensivel('minha mãe faleceu semana passada'), 'luto');
  assert.equal(of.assuntoSensivel('estou em tratamento de câncer'), 'saude');
  assert.equal(of.assuntoSensivel('quanto custa?'), null);
  for (const tipo of ['luto', 'cirurgia', 'saude']) {
    const t = of.textoAcolhimento(tipo);
    assert.equal(rup.violacaoRuptura(t), null);
    assert.doesNotMatch(t, /http|R\$|Ruptura|turma/, 'sem oferta');
  }
});

test('perfil pela campanha: PR com JACOMECEI, valor, geral, ex-paciente', () => {
  assert.deepEqual(of.perfilDaCampanha({ id: 20, publico: 'pr_sem_ruptura' }), { perfil: 'pr', clienteTable: false });
  assert.deepEqual(of.perfilDaCampanha({ id: 21, publico: 'pos_preconsulta' }), { perfil: 'valor', clienteTable: false });
  assert.deepEqual(of.perfilDaCampanha({ id: 23, publico: 'pos_preconsulta' }), { perfil: 'geral', clienteTable: false });
  assert.deepEqual(of.perfilDaCampanha({ id: 17, publico: 'quiz_sem_pr' }), { perfil: 'geral', clienteTable: false });
  assert.deepEqual(of.perfilDaCampanha({ id: 24, publico: 'ex_paciente' }), { perfil: 'geral', clienteTable: true });
});

// ─── Conversa de ponta a ponta com o Hub falso ─────────────────────────────

function cenario({ janela = true, respostas = [], recusa = null } = {}) {
  const log = { enviadas: [], handoffs: [], encerradas: [], pedidos: [] };
  of.setRupturaOficialTestDependencies({
    janelaAberta: () => janela,
    gerar: async (args) => {
      log.pedidos.push(args);
      return rup.normalizarRespostaRuptura(respostas.shift(), { perfil: args.perfil, linkEnviado: args.linkEnviado, mensagemDela: args.mensagem, canal: args.canal });
    },
    enviar: async ({ phone, body }) => { if (recusa) return { ok: false, recusado: true, motivo: recusa }; log.enviadas.push({ phone, body }); return { ok: true }; },
    handoff: async (h) => { log.handoffs.push(h); return { ok: true }; },
    encerrar: async (e) => { log.encerradas.push(e); return { ok: true }; },
  });
  return { log, setJanela: (v) => { janela = v; } };
}

test('PR responde ao disparo: perfil pr, canal oficial, link com o código, sem "outro número"', async () => {
  const phone = '5511900001001';
  const { log } = cenario({ respostas: [resposta({ leadMessage: 'Oi! Aqui é da equipe da Evelyn. Com o seu código, sai por R$ 297.', etapa: 'oferta' })] });
  try {
    await of.receberOficial({ phone, texto: 'como funciona?', campanha: { id: 20, nome: 'Ruptura · PR', publico: 'pr_sem_ruptura', oferta: 'ruptura' } }, { imediato: true });
    assert.equal(log.pedidos[0].perfil, 'pr');
    assert.equal(log.pedidos[0].canal, 'oficial');
    assert.match(log.pedidos[0].contextoExtra, /WhatsApp OFICIAL/);
    assert.match(log.pedidos[0].contextoExtra, /PRIMEIRA mensagem/);
    assert.equal(log.enviadas.length, 1);
    assert.ok(log.enviadas[0].body.includes(rup.LINKS_RUPTURA.pr), 'link do perfil anexado');
    assert.equal(log.handoffs.length, 0);
  } finally { of.resetRupturaOficialTestDependencies(); }
});

test('"Quero Reagendar" vai para a Karina, que responde por aqui mesmo', async () => {
  const phone = '5511900001002';
  const { log } = cenario({ respostas: [resposta({ leadMessage: 'A Ruptura começa dia 11/1!', etapa: 'oferta' })] });
  try {
    await of.receberOficial({ phone, texto: 'Quero Reagendar', campanha: { id: 20, publico: 'pr_sem_ruptura', oferta: 'ruptura' } }, { imediato: true });
    assert.equal(log.enviadas[0].body, rup.respostaCritica(rup.MOTIVO_AGENDAMENTO, 'oficial'));
    assert.match(log.enviadas[0].body, /por aqui mesmo/);
    assert.doesNotMatch(log.enviadas[0].body, /outro número/);
    assert.equal(log.handoffs[0].motivo, rup.MOTIVO_AGENDAMENTO);
    // Depois do handoff, o agente não fala mais.
    const r = await of.processarOficial(phone, 'oi?');
    assert.equal(r.acao, 'fora_do_agente');
    assert.equal(log.enviadas.length, 1);
  } finally { of.resetRupturaOficialTestDependencies(); }
});

test('bot de outra empresa: ignorado, sem modelo e sem envio', async () => {
  const phone = '5511900001003';
  const { log } = cenario();
  try {
    const r = await of.receberOficial({ phone, texto: BOTS[3], campanha: { id: 17, publico: 'quiz_sem_pr', oferta: 'ruptura' } }, { imediato: true });
    assert.equal(r.acao, 'bot_ignorado');
    assert.equal(log.pedidos.length, 0);
    assert.equal(log.enviadas.length, 0);
  } finally { of.resetRupturaOficialTestDependencies(); }
});

test('cirurgia: acolhimento sem oferta, o agente sai sem chamar a Karina', async () => {
  const phone = '5511900001004';
  const { log } = cenario();
  try {
    await of.receberOficial({ phone, texto: 'Vou passar por um procedimento cirúrgico amanhã', campanha: { id: 24, publico: 'ex_paciente', oferta: 'ruptura' } }, { imediato: true });
    assert.equal(log.pedidos.length, 0, 'o modelo nem é chamado');
    assert.equal(log.enviadas[0].body, of.textoAcolhimento('cirurgia'));
    assert.equal(log.encerradas[0].motivo, 'acolhimento_cirurgia');
    assert.equal(log.handoffs.length, 0);
  } finally { of.resetRupturaOficialTestDependencies(); }
});

test('fora das 9h às 20h: espera; quando a janela abre, responde com desculpa pela demora', async () => {
  const phone = '5511900001005';
  const c = cenario({ janela: false, respostas: [resposta({ leadMessage: 'Oi! Desculpa a demora. A Table Clinic é a clínica da Evelyn.', etapa: 'oferta' })] });
  try {
    const r = await of.receberOficial({ phone, texto: 'O que é Table Clinic?', campanha: { id: 17, publico: 'quiz_sem_pr', oferta: 'ruptura' } }, { imediato: true });
    assert.equal(r.acao, 'esperando_janela');
    assert.equal(c.log.enviadas.length, 0);
    c.setJanela(true);
    of.setRupturaOficialTestDependencies({
      ...{}, janelaAberta: () => true, agora: () => Date.now() + 3 * 60 * 60 * 1000,
      gerar: async (args) => { c.log.pedidos.push(args); return rup.normalizarRespostaRuptura(resposta({ leadMessage: 'Oi! Desculpa a demora. A Table Clinic é a clínica da Evelyn.', etapa: 'oferta' }), { perfil: args.perfil, mensagemDela: args.mensagem, canal: 'oficial' }); },
      enviar: async (e) => { c.log.enviadas.push(e); return { ok: true }; },
      handoff: async (h) => { c.log.handoffs.push(h); return { ok: true }; },
    });
    assert.equal(await of.processarPendentesOficial(), 1);
    assert.equal(c.log.enviadas.length, 1);
    assert.match(c.log.pedidos[0].contextoExtra, /desculpa curto pela demora/);
    assert.equal(await of.processarPendentesOficial(), 0, 'a fila esvazia');
  } finally { of.resetRupturaOficialTestDependencies(); }
});

test('janela de 24h fechada: nada sai e a Karina fica sabendo', async () => {
  const phone = '5511900001006';
  const { log } = cenario({ recusa: 'janela_24h_fechada', respostas: [resposta({ leadMessage: 'Oi!', etapa: 'oferta' })] });
  try {
    const r = await of.receberOficial({ phone, texto: 'oi', campanha: { id: 17, publico: 'quiz_sem_pr', oferta: 'ruptura' } }, { imediato: true });
    assert.equal(r.acao, 'recusado_pelo_hub');
    assert.equal(log.handoffs[0].motivo, 'janela_fechada');
  } finally { of.resetRupturaOficialTestDependencies(); }
});

test('ex-paciente: o modelo sabe que é cliente, sem nada clínico', async () => {
  const phone = '5511900001007';
  const { log } = cenario({ respostas: [resposta({ leadMessage: 'Que carinho, obrigada!', etapa: 'oferta' })] });
  try {
    await of.receberOficial({ phone, texto: 'Sds de Vcs ❤️❤️', campanha: { id: 24, publico: 'ex_paciente', oferta: 'ruptura' } }, { imediato: true });
    assert.equal(log.pedidos[0].clienteTable, true);
    assert.equal(log.pedidos[0].perfil, 'geral');
    assert.ok(log.enviadas[0].body.includes(rup.LINKS_RUPTURA.geral));
  } finally { of.resetRupturaOficialTestDependencies(); }
});
