// Modo consulta_evelyn: primeira consulta com a Evelyn (R$ 600), para quem
// vem da página /consulta-evelyn do aquisicao-table.
//
// Duas partes:
//   1. as travas e o contrato, sem LLM e sem rede;
//   2. a conversa inteira, de verdade: webhook do inbound → abertura → link →
//      "paguei" → aviso da Karina e carimbo no Hub, com um Redis falso em
//      memória (RESP) e o HTTP interceptado em axios.defaults.adapter. Só o
//      modelo é trocado, por respostas roteirizadas que passam pela mesma
//      normalização (e pelas mesmas travas) que a resposta real.
//
// O EXEMPLO é copiado, letra por letra, em aquisicao-table/tests/
// consultaEvelynPagina.test.js, que confere que a página gera exatamente isto.

import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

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

// HTTP de tudo (Z-API das duas instâncias, Hub) passa por aqui.
const axios = (await import('axios')).default;
const chamadas = [];
axios.defaults.adapter = async (cfg) => {
  let data = cfg.data;
  try { data = typeof data === 'string' ? JSON.parse(data) : data; } catch {}
  // Clientes de axios.create() mandam só o caminho; a instância está no baseURL.
  const url = /^https?:/.test(cfg.url) ? cfg.url : `${cfg.baseURL || ''}${cfg.url}`;
  chamadas.push({ url, data });
  const corpo = /elegibilidade|eligib|contato/i.test(url) ? { allowed: true } : { ok: true };
  return { data: corpo, status: 200, statusText: 'OK', headers: {}, config: cfg };
};

const { getRedis } = await import('../src/redis.js');
const conn = getRedis();
await conn.connect();
await new Promise(r => (conn.status === 'ready' ? r() : conn.once('ready', r)));

const { detectarEntrada, extrairRespostasDaPagina, FRASES } = await import('../src/inbound/entry.js');
const ev = await import('../src/inbound/consultaEvelyn.js');
const handler = await import('../src/inbound/handler.js');
const { handleZapiInbound } = await import('../src/webhook/zapiInboundHandler.js');
const resgate = await import('../src/inbound/paginaResgate.js');
const store = await import('../src/conversation/store.js');

test.after(async () => {
  conn.disconnect();
  redisFalso.close();
});

export const EXEMPLO_EVELYN = [
  'Oi! Meu nome é Ana. Quero saber mais sobre a primeira consulta com a Evelyn Liu.',
  '',
  'Já tentei: dieta ou cortar carboidrato, nutricionista, terapia ou psiquiatra.',
  'O que mais pesa: como por ansiedade ou estresse.',
  'Com minhas palavras: chego em casa exausta e ataco a geladeira.',
].join('\n');

const resposta = (o) => JSON.stringify({
  leadMessage: '', nome: '', etapa: 'oferta', handoff: false, handoffMotivo: '',
  redflag: false, redflagMotivo: '', sdrBriefing: '', ...o,
});
const CHECKOUT = 'https://checkout.infinitepay.io/tableclinic/m6aWHyDZSU';

// ─── 1. Entrada e contrato ──────────────────────────────────────────────────

test('a mensagem da página da Evelyn entra com origem própria', () => {
  const e = detectarEntrada({}, EXEMPLO_EVELYN);
  assert.equal(e.match, true);
  assert.equal(e.origem, 'evelyn');
  assert.equal(detectarEntrada({}, FRASES.evelyn).origem, 'evelyn');
});

test('as respostas da página da Evelyn são lidas pelo mesmo parser da bio', () => {
  const r = extrairRespostasDaPagina(EXEMPLO_EVELYN);
  assert.deepEqual(r.tentativas, ['dieta', 'nutri', 'psi']);
  assert.equal(r.padrao, 'escape');
  assert.equal(r.nome, 'Ana');
  assert.equal(r.relato, 'chego em casa exausta e ataco a geladeira.');
});

test('a frase aguenta acento comido, caixa e emoji', () => {
  assert.equal(detectarEntrada({}, 'oi quero saber mais sobre a PRIMEIRA CONSULTA com a evelyn liu 🙏').origem, 'evelyn');
});

test('mensagem da bio que cita a Evelyn continua sendo da bio', () => {
  const bio = 'Oi! Vim pela bio e quero saber mais sobre o acompanhamento da Table Clinic.\n'
    + 'Com minhas palavras: queria a primeira consulta com a Evelyn se der.';
  assert.equal(detectarEntrada({}, bio).origem, 'bio');
});

test('o resgate aceita a página da Evelyn e guarda a origem dela', async () => {
  const gravado = new Map();
  resgate.setPaginaResgateTestDependencies({
    safeSet: async (k, v) => { gravado.set(k, v); return 'OK'; },
    isBlocked: async () => false,
    temConversaInbound: async () => false,
    agora: () => 1_000_000,
  });
  try {
    const r = await resgate.registrarPaginaPendente({ telefone: '5511988887777', mensagem: EXEMPLO_EVELYN });
    assert.equal(r.ok, true);
    assert.equal(JSON.parse(gravado.get('inbound_pagina:5511988887777')).origem, 'evelyn');
  } finally {
    resgate.resetPaginaResgateTestDependencies();
  }
});

// ─── 2. Travas (sem LLM) ────────────────────────────────────────────────────

test('o link oficial e o valor oficial passam', () => {
  const r = ev.normalizarRespostaConsultaEvelyn(resposta({
    leadMessage: `Perfeito! Aqui está o link pra garantir sua consulta de R$ 600: ${CHECKOUT}`,
    etapa: 'link_enviado',
  }), { linkEnviado: false });
  assert.equal(r.violacao, null);
  assert.equal(r.handoff, false);
  assert.equal(r.linkEnviado, true, 'link enviado é apurado pelo texto, não pelo modelo');
  assert.equal(r.etapa, 'link_enviado');
});

test('link que não é o checkout não sai: vira handoff com resposta segura', () => {
  const r = ev.normalizarRespostaConsultaEvelyn(resposta({
    leadMessage: 'Dá uma olhada aqui: https://pay.cakto.com.br/sncsmgt',
  }));
  assert.equal(r.violacao, 'link_desconhecido');
  assert.equal(r.leadMessage, ev.RESPOSTA_SEGURA);
  assert.equal(r.handoff, true);
  assert.equal(r.handoffMotivo, 'fora_do_roteiro');
});

test('o checkout antigo (sem página de obrigado) não sai mais', () => {
  assert.equal(ev.CONSULTA_EVELYN.checkout, 'https://checkout.infinitepay.io/tableclinic/m6aWHyDZSU');
  assert.equal(ev.violacaoConsultaEvelyn('Aqui está: https://checkout.infinitepay.io/tableclinic/dciMMUtcdk'), 'link_desconhecido');
});

test('valor diferente de R$ 600 não sai', () => {
  for (const texto of ['O acompanhamento sai por R$ 1.200 por mês.', 'Hoje faço por R$ 500.', 'São R$97 no Protocolo Raiz.']) {
    const r = ev.normalizarRespostaConsultaEvelyn(resposta({ leadMessage: texto }));
    assert.equal(r.violacao, 'valor_inventado', texto);
    assert.equal(r.handoff, true);
  }
  assert.equal(ev.violacaoConsultaEvelyn('São R$600,00, pagos antes.'), null);
});

test('oferecer pré-consulta é barrado; dizer que a Evelyn não faz, não', () => {
  assert.equal(ev.violacaoConsultaEvelyn('Que tal marcar uma pré-consulta gratuita antes?'), 'ofereceu_pre_consulta');
  assert.equal(ev.violacaoConsultaEvelyn('Posso ver uma pre consulta pra você.'), 'ofereceu_pre_consulta');
  assert.equal(ev.violacaoConsultaEvelyn('A Evelyn não faz pré-consulta: com ela o primeiro encontro já é a consulta.'), null);
});

test('agendar sem pagamento é barrado', () => {
  for (const texto of ['Agendei pra quinta às 15h, tá?', 'Fica marcado então!', 'Sua consulta está marcada para terça.']) {
    assert.equal(ev.violacaoConsultaEvelyn(texto), 'agendou_sem_pagamento', texto);
  }
  assert.equal(ev.violacaoConsultaEvelyn('Assim que o pagamento cair, a Karina te chama pra marcar o dia e o horário.'), null);
});

test('"pago" é venda mesmo sem o booleano do modelo', () => {
  const r = ev.normalizarRespostaConsultaEvelyn(resposta({
    leadMessage: 'Que bom, Ana! A Karina, que cuida da agenda da Evelyn, vai te chamar de outro número pra marcar.',
    etapa: 'pago',
  }), { linkEnviado: true });
  assert.equal(r.handoff, true);
  assert.equal(r.handoffMotivo, ev.MOTIVO_VENDA_EVELYN);
});

test('venda sem link enviado na conversa não é venda: uma pessoa confere', () => {
  const r = ev.normalizarRespostaConsultaEvelyn(resposta({
    leadMessage: 'Que bom! A Karina vai te chamar de outro número.',
    handoff: true, handoffMotivo: ev.MOTIVO_VENDA_EVELYN, etapa: 'pago',
  }), { linkEnviado: false });
  assert.equal(r.handoff, true);
  assert.equal(r.handoffMotivo, 'fora_do_roteiro');
  assert.match(r.sdrBriefing, /link da consulta não foi enviado/);
});

test('prometer a equipe sem marcar handoff vira handoff (visto com o modelo real)', () => {
  const r = ev.normalizarRespostaConsultaEvelyn(resposta({
    leadMessage: 'Essa eu prefiro confirmar com a equipe pra não te passar nada errado, Ana. A Karina vai te falar sobre isso quando entrar em contato. Quer que eu mande o link?',
    etapa: 'oferta', handoff: false,
  }));
  assert.equal(r.handoff, true);
  assert.equal(r.handoffMotivo, 'fora_do_roteiro');
  assert.match(r.sdrBriefing, /não sabe responder/);
});

test('falar da Karina no pós-venda ou no link não dispara handoff à toa', () => {
  const r = ev.normalizarRespostaConsultaEvelyn(resposta({
    leadMessage: `Aqui está: ${CHECKOUT}\n\nAssim que o pagamento cair, a Karina, que cuida da agenda da Evelyn, te chama de outro número pra marcar o dia e o horário.`,
    etapa: 'link_enviado',
  }), { linkEnviado: false });
  assert.equal(r.handoff, false);
});

test('motivo inventado pelo modelo vira fora_do_roteiro', () => {
  const r = ev.normalizarRespostaConsultaEvelyn(resposta({
    leadMessage: 'Vou chamar a equipe.', handoff: true, handoffMotivo: 'duvida_convenio',
  }));
  assert.equal(r.handoffMotivo, 'fora_do_roteiro');
});

test('JSON inválido não gera mensagem: vira handoff técnico', () => {
  const r = ev.normalizarRespostaConsultaEvelyn('Claro! Vou te mandar o link.');
  assert.equal(r.ok, false);
  assert.equal(r.leadMessage, '');
  assert.equal(r.handoffMotivo, 'erro_tecnico');
});

test('travessão sai da mensagem no código', () => {
  const r = ev.normalizarRespostaConsultaEvelyn(resposta({ leadMessage: 'A consulta é com ela — e o valor é abatido depois.' }));
  assert.ok(!r.leadMessage.includes('—'));
});

test('comprovante só conta no modo da Evelyn e depois do link', () => {
  const foto = { image: { imageUrl: 'x' } };
  assert.equal(ev.ehComprovanteConsultaEvelyn(foto, { modo: 'consulta_evelyn', linkEnviado: true }), true);
  assert.equal(ev.ehComprovanteConsultaEvelyn(foto, { modo: 'consulta_evelyn', linkEnviado: false }), false);
  assert.equal(ev.ehComprovanteConsultaEvelyn(foto, { linkEnviado: true }), false);
  assert.equal(ev.ehComprovanteConsultaEvelyn({ text: { message: 'oi' } }, { modo: 'consulta_evelyn', linkEnviado: true }), false);
});

test('o prompt tem o link, o valor, a regra da pré-consulta e o motivo da venda', () => {
  const prompt = readFileSync(join(root, 'config/prompts/consulta-evelyn.txt'), 'utf-8');
  assert.ok(prompt.includes(CHECKOUT));
  assert.ok(prompt.includes('R$ 600'));
  assert.match(prompt, /A EVELYN NÃO FAZ PRÉ-CONSULTA/);
  assert.ok(prompt.includes(ev.MOTIVO_VENDA_EVELYN));
  assert.ok(!prompt.includes('—'), 'o prompt não pode dar o exemplo do travessão que proíbe');
  assert.ok(prompt.includes('Mais de 500'), 'claim aprovado: +500 acompanhadas');
});

test('o aviso da Karina usa as palavras do Felipe para a venda', () => {
  const sender = readFileSync(join(root, 'src/zapi/sender.js'), 'utf-8');
  assert.match(sender, /venda_primeira_consulta_evelyn:\s*'💰 Venda realizada primeira consulta Evelyn Liu'/);
  assert.equal(ev.ROTULO_VENDA_EVELYN, 'venda realizada primeira consulta Evelyn Liu');
  assert.ok(ev.MOTIVO_VENDA_EVELYN.length <= 40, 'inbound_leads.handoff_motivo é VARCHAR(40) no Hub');
});

test('a primeira mensagem gera valor: sem preço, sem link, com uma pergunta', () => {
  const i = ev.instrucaoPrimeiraConsultaEvelyn({ mensagemDela: EXEMPLO_EVELYN, nome: 'Ana', temRespostas: true });
  assert.match(i, /ACOLHIMENTO E VALOR/);
  assert.match(i, /NÃO fale de valor nem de pagamento/);
  assert.doesNotMatch(i, /R\$ 600/, 'o preço não vai na primeira mensagem');
  assert.match(i, /NÃO pergunte isso de novo/);
  const semRespostas = ev.instrucaoPrimeiraConsultaEvelyn({ mensagemDela: FRASES.evelyn });
  assert.match(semRespostas, /Não fale de valor ainda/);
});

test('o prompt manda o valor antes do preço, e o preço no máximo na segunda mensagem', () => {
  const prompt = readFileSync(join(root, 'config/prompts/consulta-evelyn.txt'), 'utf-8');
  assert.match(prompt, /PRIMEIRO O VALOR, DEPOIS O PREÇO/);
  assert.match(prompt, /no máximo na sua segunda mensagem/);
  assert.match(prompt, /responda NA HORA, sem desviar/, 'se ela pergunta o preço, ele vem');
});

test('o contexto diz ao modelo se o valor já foi dito', () => {
  assert.match(ev.contextoConsultaEvelyn({ precoApresentado: false }), /ainda NÃO disse o valor/);
  assert.match(ev.contextoConsultaEvelyn({ precoApresentado: true }), /JÁ FOI DITO/);
});

test('preço dito vira estado; link sem preço antes ganha o valor do lado', () => {
  const comPreco = ev.normalizarRespostaConsultaEvelyn(resposta({
    leadMessage: 'A primeira consulta é com a própria Evelyn, R$ 600, pagos antes. Quer que eu mande o link?', etapa: 'oferta',
  }));
  assert.equal(comPreco.precoApresentado, true);
  const semPreco = ev.normalizarRespostaConsultaEvelyn(resposta({ leadMessage: 'Que bom, Ana! Me conta mais?', etapa: 'acolhimento' }));
  assert.equal(semPreco.precoApresentado, false);

  const linkCru = ev.normalizarRespostaConsultaEvelyn(resposta({ leadMessage: `Aqui está: ${CHECKOUT}`, etapa: 'link_enviado' }),
    { linkEnviado: false, precoApresentado: false });
  assert.ok(linkCru.leadMessage.endsWith(ev.LEMBRETE_PRECO));
  assert.equal(linkCru.precoApresentado, true);
  assert.equal(linkCru.violacao, null, 'o lembrete não fura a trava de valor');

  const linkDepois = ev.normalizarRespostaConsultaEvelyn(resposta({ leadMessage: `Aqui está: ${CHECKOUT}`, etapa: 'link_enviado' }),
    { linkEnviado: false, precoApresentado: true });
  assert.equal(linkDepois.leadMessage, `Aqui está: ${CHECKOUT}`, 'valor já dito: o link vai sozinho');
});

// ─── 3. Conversa inteira ────────────────────────────────────────────────────

let seq = 0;
async function chega(phone, corpo) {
  const res = { status: () => res, json: () => res };
  await handleZapiInbound({ body: { type: 'ReceivedCallback', phone, messageId: `m${++seq}`, ...corpo } }, res);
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

test('conversa da Evelyn: valor, preço, link, "paguei" vira venda para a Karina', async () => {
  const phone = '5511955554444';
  const pedidos = [];
  const roteiro = [
    resposta({ leadMessage: 'Faz uns dois anos, depois que o trabalho apertou, faz sentido. A primeira consulta é com a própria Evelyn, sobre a sua história e o que está por trás da comida, e ela indica o caminho pro seu caso.\n\nO valor é R$ 600, pagos antes pra garantir o horário, e abatido se você seguir pro acompanhamento com ela. Quer que eu mande o link?', etapa: 'oferta' }),
    resposta({ leadMessage: `Aqui está: ${CHECKOUT}\n\nAssim que o pagamento cair, a Karina te chama de outro número pra marcar o dia e o horário.`, etapa: 'link_enviado' }),
    resposta({ leadMessage: 'Que bom, Ana! A Karina, que cuida da agenda da Evelyn, vai te chamar aqui de outro número pra marcar o dia e o horário da sua consulta. Fica de olho, tá?', etapa: 'pago', handoff: true, handoffMotivo: ev.MOTIVO_VENDA_EVELYN, sdrBriefing: 'Ansiedade à noite. Pagou.' }),
  ];
  handler.setConsultaEvelynTestDependencies({
    gerarPrimeira: async (args) => {
      pedidos.push({ tipo: 'primeira', ...args });
      return ev.normalizarRespostaConsultaEvelyn(resposta({
        leadMessage: 'Oi, Ana! Aqui é da equipe da Evelyn Liu. Chegar em casa exausta e ir pra geladeira, depois de tanta coisa tentada, cansa. O que você tentou olhava pro prato; a Evelyn olha pro que vem antes.\n\nHá quanto tempo isso acontece?',
        etapa: 'acolhimento',
      }), { linkEnviado: false, precoApresentado: false });
    },
    gerarResposta: async (args) => {
      pedidos.push({ tipo: 'resposta', ...args });
      return ev.normalizarRespostaConsultaEvelyn(roteiro.shift(), { linkEnviado: args.linkEnviado, precoApresentado: args.precoApresentado });
    },
  });

  try {
    // 1. Chega a mensagem da página: acolhe e gera valor, sem preço.
    await chega(phone, { text: { message: EXEMPLO_EVELYN } });
    let estado = await store.getInboundState(phone);
    assert.equal(estado.modo, 'consulta_evelyn');
    assert.equal(estado.origem, 'evelyn');
    assert.equal(estado.precoApresentado, false);
    assert.equal(pedidos[0].temRespostas, true);
    assert.equal(pedidos[0].nome, 'Ana');
    const abertura = enviadasPara('inbound', phone);
    assert.equal(abertura.length, 1, 'a abertura sai pelo número do inbound');
    assert.doesNotMatch(abertura[0].data.message, /R\$/, 'preço não vai na primeira mensagem');
    assert.ok(!abertura[0].data.message.includes(CHECKOUT), 'link não vai na primeira mensagem');
    assert.ok(chamadas.some(c => /inbound\/event/.test(c.url) && c.data?.source === 'inbound_evelyn'),
      'o funil do Hub recebe a origem própria');

    // 2. Ela responde: como é a consulta e o preço.
    await chega(phone, { text: { message: 'uns dois anos, desde que o trabalho apertou' } });
    await aguardar(() => enviadasPara('inbound', phone).length === 2);
    assert.equal(pedidos[1].precoApresentado, false, 'o modelo sabe que o valor ainda não foi dito');
    assert.match(enviadasPara('inbound', phone)[1].data.message, /R\$ 600/);
    await new Promise(r => setTimeoutOriginal(r, 50));
    estado = await store.getInboundState(phone);
    assert.equal(estado.precoApresentado, true);

    // 3. Ela quer o link.
    await chega(phone, { text: { message: 'quero sim' } });
    await aguardar(() => enviadasPara('inbound', phone).length === 3);
    await aguardar(() => pedidos.length === 3);
    assert.equal(pedidos[2].linkEnviado, false);
    assert.equal(pedidos[2].precoApresentado, true);
    assert.equal(enviadasPara('inbound', phone)[2].data.message.includes(ev.LEMBRETE_PRECO), false, 'valor já dito, não repete');
    assert.ok(enviadasPara('inbound', phone)[2].data.message.includes(CHECKOUT));
    await new Promise(r => setTimeoutOriginal(r, 50));
    estado = await store.getInboundState(phone);
    assert.equal(estado.linkEnviado, true);

    // 4. Ela pagou.
    await chega(phone, { text: { message: 'paguei!' } });
    await aguardar(() => pedidos.length === 4 && enviadasPara('inbound', phone).length === 4);
    await aguardar(() => chamadas.some(c => /inbound\/event/.test(c.url) && c.data?.motivo === ev.MOTIVO_VENDA_EVELYN));
    assert.equal(pedidos[3].linkEnviado, true, 'o modelo sabe que o link já foi');

    const aviso = enviadasPara('karina').map(c => c.data.message).find(m => /Venda realizada primeira consulta Evelyn Liu/.test(m));
    assert.ok(aviso, 'a Karina recebe o aviso com o motivo da venda');
    assert.match(aviso, /Confira o pagamento no InfinitePay/);
    assert.match(aviso, /Página da primeira consulta com a Evelyn/);
    assert.ok(!/Disponibilidade/.test(aviso), 'funil da Evelyn não fala de disponibilidade');
    assert.ok(!chamadas.some(c => /handoff-agendamento/.test(c.url)), 'card não vai para pré-consulta: a Evelyn não faz');

    // O histórico guarda as falas DELA também.
    const hist = await store.getHistory(phone);
    assert.ok(hist.some(m => m.role === 'user' && m.content === 'quero sim'));
    assert.ok(hist.some(m => m.role === 'user' && m.content === 'paguei!'));

    // 5. Depois do handoff, o agente não fala mais: repasse para o Hub.
    const antes = enviadasPara('inbound', phone).length;
    await chega(phone, { text: { message: 'obrigada!' } });
    assert.equal(enviadasPara('inbound', phone).length, antes);
    assert.ok(chamadas.some(c => /zapi\/ops/.test(c.url)));
  } finally {
    handler.resetConsultaEvelynTestDependencies();
  }
});

test('comprovante em foto depois do link: resposta fixa e venda, sem LLM', async () => {
  const phone = '5511933332222';
  let chamouModelo = 0;
  handler.setConsultaEvelynTestDependencies({
    gerarPrimeira: async () => ev.normalizarRespostaConsultaEvelyn(resposta({
      leadMessage: 'Oi! Aqui é da equipe da Evelyn Liu. Quer que eu te mande o link da consulta?', etapa: 'oferta',
    })),
    gerarResposta: async (args) => {
      chamouModelo++;
      return ev.normalizarRespostaConsultaEvelyn(resposta({
        leadMessage: `Aqui está: ${CHECKOUT}`, etapa: 'link_enviado',
      }), { linkEnviado: args.linkEnviado, precoApresentado: args.precoApresentado });
    },
  });
  try {
    await chega(phone, { text: { message: FRASES.evelyn } });
    await chega(phone, { text: { message: 'manda o link' } });
    await aguardar(() => enviadasPara('inbound', phone).length === 2);
    await new Promise(r => setTimeoutOriginal(r, 50));
    assert.equal((await store.getInboundState(phone)).linkEnviado, true);

    await chega(phone, { image: { imageUrl: 'https://exemplo/comprovante.jpg' } });
    assert.equal(chamouModelo, 1, 'o comprovante não passa pelo modelo');
    const ultima = enviadasPara('inbound', phone).at(-1).data.message;
    assert.equal(ultima, ev.RESPOSTA_COMPROVANTE);
    await aguardar(() => enviadasPara('karina').some(c => /Venda realizada primeira consulta Evelyn Liu/.test(c.data.message) && c.data.message.includes('933332222')));
    assert.equal(await store.isHandedOff(phone), true);
  } finally {
    handler.resetConsultaEvelynTestDependencies();
  }
});

test('mensagem que fura trava na conversa não sai: resposta segura e handoff', async () => {
  const phone = '5511922221111';
  handler.setConsultaEvelynTestDependencies({
    gerarPrimeira: async () => ev.normalizarRespostaConsultaEvelyn(resposta({
      leadMessage: 'Oi! Aqui é da equipe da Evelyn Liu. O que te trouxe até ela agora?', etapa: 'acolhimento',
    })),
    gerarResposta: async (args) => ev.normalizarRespostaConsultaEvelyn(resposta({
      leadMessage: 'Se preferir, temos uma pré-consulta gratuita com a equipe!', etapa: 'oferta',
    }), { linkEnviado: args.linkEnviado }),
  });
  try {
    await chega(phone, { text: { message: FRASES.evelyn } });
    await chega(phone, { text: { message: 'achei caro' } });
    await aguardar(() => enviadasPara('inbound', phone).length === 2);
    const enviada = enviadasPara('inbound', phone)[1].data.message;
    assert.equal(enviada, ev.RESPOSTA_SEGURA);
    assert.ok(!/pr[eé]-consulta/i.test(enviada));
    await aguardar(() => enviadasPara('karina').some(c => c.data.message.includes('922221111') && /ofereceu_pre_consulta/.test(c.data.message)));
  } finally {
    handler.resetConsultaEvelynTestDependencies();
  }
});
