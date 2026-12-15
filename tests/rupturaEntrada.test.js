// Modo ruptura de ponta a ponta (webhook → handler → envio), com Redis e HTTP
// falsos, sem LLM. 15/12/2026: ex-pacientes da campanha "Ruptura ·
// Ex-pacientes" eram barradas como paciente e ficavam sem resposta.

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

const { FRASES_RUPTURA, FRASES } = await import('../src/inbound/entry.js');
const rup = await import('../src/inbound/ruptura.js');
const handler = await import('../src/inbound/handler.js');
const { handleZapiInbound } = await import('../src/webhook/zapiInboundHandler.js');
const store = await import('../src/conversation/store.js');

test.after(async () => {
  conn.disconnect();
  redisFalso.close();
});

const resposta = (o) => JSON.stringify({
  leadMessage: '', nome: '', etapa: 'oferta', handoff: false, handoffMotivo: '',
  redflag: false, redflagMotivo: '', sdrBriefing: '', ...o,
});

let seq = 0;
async function chega(phone, corpo) {
  const res = { status: () => res, json: () => res };
  await handleZapiInbound({ body: { type: 'ReceivedCallback', phone, messageId: `r${++seq}`, ...corpo } }, res);
}
const enviadasPara = (instancia, phone) => chamadas
  .filter(c => c.url.includes(`/instances/${instancia}/`) && c.url.endsWith('/send-text'))
  .filter(c => !phone || c.data?.phone === phone);
const aguardar = async (cond, ms = 3000) => {
  const ate = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > ate) throw new Error('tempo esgotado');
    await new Promise(r => setTimeoutOriginal(r, 10));
  }
};

const pedidos = [];
function roteiro(respostas) {
  pedidos.length = 0;
  handler.setRupturaTestDependencies({
    gerarPrimeira: async (args) => {
      pedidos.push({ tipo: 'primeira', ...args });
      return rup.normalizarRespostaRuptura(resposta({
        leadMessage: 'Oi! Que bom te ver por aqui. A Ruptura são 8 semanas ao vivo com a Evelyn, a partir de 11/1. Ficou alguma dúvida?',
        etapa: 'acolhimento',
      }), { perfil: args.perfil, linkEnviado: false, mensagemDela: args.mensagemDela, primeira: true });
    },
    gerarResposta: async (args) => {
      pedidos.push({ tipo: 'resposta', ...args });
      return rup.normalizarRespostaRuptura(respostas.shift(), { perfil: args.perfil, linkEnviado: args.linkEnviado, mensagemDela: args.mensagem });
    },
  });
}

for (const [phone, rotulo] of [['5511900000271', 'ex-paciente'], ['5511900000272', 'paciente ativa'], ['5511900000273', 'cliente (venda ganha)']]) {
  test(`${rotulo} que entra pela frase da Ruptura é atendida, sem card de captação`, async () => {
    roteiro([]);
    try {
      await chega(phone, { text: { message: FRASES_RUPTURA.geral } });
      await aguardar(() => enviadasPara('inbound', phone).length === 1);
      const estado = await store.getInboundState(phone);
      assert.equal(estado.modo, 'ruptura');
      assert.ok(estado.vinculoHub, 'o vínculo vira estado');
      assert.equal(pedidos[0].clienteTable, true, 'o modelo sabe que é cliente, sem status clínico');
      assert.equal(JSON.stringify(pedidos[0]).includes('ativo'), false, 'status clínico não chega ao modelo');
      assert.ok(!chamadas.some(c => /webhook\/quiz$/.test(c.url) && c.data?.phone === phone), 'sem card de captação');
      assert.ok(!enviadasPara('karina').some(c => c.data.message.includes(phone.slice(-9)) && /já é paciente|vínculo no Hub/.test(c.data.message)),
        'a Karina não recebe "já paciente": o agente atende');
    } finally {
      handler.resetRupturaTestDependencies();
    }
  });
}

test('paciente continua barrada fora da Ruptura (entrada comum)', async () => {
  const phone = '5511900000271';
  await store.deactivateLead(phone);
  await chega(phone, { text: { message: FRASES.anuncio } });
  await new Promise(r => setTimeoutOriginal(r, 50));
  assert.equal(enviadasPara('inbound', phone).filter(c => !/Ruptura/.test(c.data.message)).length, 0);
  assert.equal(await store.temConversaInbound(phone), false);
});

test('conversa da Ruptura: dúvida, link anexado pelo código, reclamação vai para a Karina', async () => {
  const phone = '5543900000894';
  roteiro([
    resposta({ leadMessage: 'Fica sim, as aulas ficam gravadas até o fim da turma.\n\nQuer que eu te mande o link?', etapa: 'oferta' }),
    resposta({ leadMessage: 'Toda segunda às 20h, pelo Zoom.', etapa: 'link_enviado' }),
    resposta({ leadMessage: 'A sessão individual faz parte da Ruptura, quer garantir?', etapa: 'oferta' }),
  ]);
  try {
    await chega(phone, { text: { message: FRASES_RUPTURA.pr } });
    await aguardar(() => enviadasPara('inbound', phone).length === 1);
    await aguardar(() => chamadas.some(c => /webhook\/quiz$/.test(c.url) && c.data?.phone === phone));

    await chega(phone, { text: { message: 'fica gravado?' } });
    await aguardar(() => enviadasPara('inbound', phone).length === 2);
    const segunda = enviadasPara('inbound', phone)[1].data.message;
    assert.ok(segunda.includes(rup.LINKS_RUPTURA.pr), 'o link com o código sai na segunda');
    await new Promise(r => setTimeoutOriginal(r, 50));
    assert.equal((await store.getInboundState(phone)).linkEnviado, true);
    assert.equal(await store.isHandedOff(phone), false);

    await chega(phone, { text: { message: 'que horas é?' } });
    await aguardar(() => enviadasPara('inbound', phone).length === 3);
    assert.ok(!enviadasPara('inbound', phone)[2].data.message.includes('http'), 'o link não repete');

    await chega(phone, { text: { message: 'Mas ja paguei e não tive o que foi prometido' } });
    await aguardar(() => enviadasPara('inbound', phone).length === 4);
    assert.equal(enviadasPara('inbound', phone)[3].data.message, rup.RESPOSTAS_CRITICAS[rup.MOTIVO_ACESSO_ANTERIOR]);
    await aguardar(() => enviadasPara('karina').some(c => c.data.message.includes('900000894') && /acesso a um produto que já comprou/.test(c.data.message)));
    assert.equal(await store.isHandedOff(phone), true);
  } finally {
    handler.resetRupturaTestDependencies();
  }
});
