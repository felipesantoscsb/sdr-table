// Follow-up do modo consulta_evelyn: quem recebe, quando e o que nunca sai.
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.ANTHROPIC_API_KEY ||= 'test';
process.env.ZAPI_INSTANCE_ID  ||= 'test';
process.env.ZAPI_TOKEN        ||= 'test';
process.env.ZAPI_CLIENT_TOKEN ||= 'test';
process.env.SDR_PHONE         ||= '5511999999999';
process.env.WEBHOOK_SECRET    ||= 'test';

const fu = await import('../src/inbound/followupEvelyn.js');
const ev = await import('../src/inbound/consultaEvelyn.js');

const H = 60 * 60 * 1000;
const T0 = Date.parse('2026-12-09T17:00:00Z');
const conversa = (inbound = {}, extra = {}) => ({
  modo: 'inbound', handedOff: false, ultimoPapel: 'assistant',
  inbound: { modo: 'consulta_evelyn', etapa: 'oferta', precoApresentado: true, ultimaRespostaEm: new Date(T0).toISOString(), ...inbound },
  ...extra,
});

// ─── Regra ─────────────────────────────────────────────────────────────────

test('ouviu o preço e sumiu: espera 20h, depois toque 1 de 2', () => {
  assert.deepEqual(fu.proximoFollowup(conversa(), T0 + 19 * H), { acao: 'esperar' });
  assert.deepEqual(fu.proximoFollowup(conversa(), T0 + 21 * H), { acao: 'enviar', tipo: 'preco', toque: 1, max: 2 });
});

test('toque 2 do preço vem 48h depois do primeiro; depois disso acabou', () => {
  const um = conversa({ followups: 1, followupsTotal: 1, ultimoFollowupEm: new Date(T0 + 21 * H).toISOString() });
  assert.equal(fu.proximoFollowup(um, T0 + 60 * H).acao, 'esperar');
  assert.deepEqual(fu.proximoFollowup(um, T0 + 70 * H), { acao: 'enviar', tipo: 'preco', toque: 2, max: 2 });
  const dois = conversa({ followups: 2, followupsTotal: 2, ultimoFollowupEm: new Date(T0 + 70 * H).toISOString() });
  assert.deepEqual(fu.proximoFollowup(dois, T0 + 200 * H), { acao: 'encerrar', motivo: 'toques_esgotados' });
});

test('link enviado e acolhimento: um toque só', () => {
  assert.deepEqual(fu.proximoFollowup(conversa({ linkEnviado: true, etapa: 'link_enviado' }), T0 + 21 * H),
    { acao: 'enviar', tipo: 'link', toque: 1, max: 1 });
  assert.deepEqual(fu.proximoFollowup(conversa({ precoApresentado: false, etapa: 'acolhimento' }), T0 + 21 * H),
    { acao: 'enviar', tipo: 'acolhimento', toque: 1, max: 1 });
  const feito = conversa({ linkEnviado: true, followups: 1, followupsTotal: 1, ultimoFollowupEm: new Date(T0 + 21 * H).toISOString() });
  assert.equal(fu.proximoFollowup(feito, T0 + 100 * H).acao, 'encerrar');
});

test('nunca retoma: handoff, "agora não", pago, outro modo', () => {
  assert.deepEqual(fu.proximoFollowup(conversa({}, { handedOff: true }), T0 + 30 * H), { acao: 'encerrar', motivo: 'handoff' });
  assert.equal(fu.proximoFollowup(conversa({ etapa: 'encerrada' }), T0 + 30 * H).motivo, 'etapa_encerrada');
  assert.equal(fu.proximoFollowup(conversa({ etapa: 'pago' }), T0 + 30 * H).motivo, 'etapa_pago');
  assert.equal(fu.proximoFollowup(conversa({ modo: undefined }), T0 + 30 * H).motivo, 'fora_do_modo');
  assert.equal(fu.proximoFollowup(conversa({}, { modo: 'oferta' }), T0 + 30 * H).motivo, 'fora_do_modo');
});

test('ela falou por último: não é silêncio dela, espera', () => {
  assert.deepEqual(fu.proximoFollowup(conversa({}, { ultimoPapel: 'user' }), T0 + 30 * H), { acao: 'esperar' });
});

test('teto da conversa inteira e silêncio de mais de uma semana', () => {
  assert.equal(fu.proximoFollowup(conversa({ followupsTotal: fu.TOQUES_TOTAIS }), T0 + 30 * H).motivo, 'toques_esgotados');
  assert.equal(fu.proximoFollowup(conversa(), T0 + 8 * 24 * H).motivo, 'silencio_antigo');
});

test('a espera do primeiro toque vem do ambiente', () => {
  const env = { EVELYN_FOLLOWUP_1_HORAS: '2' };
  assert.equal(fu.proximoFollowup(conversa(), T0 + 3 * H, env).acao, 'enviar');
  assert.equal(fu.followupLigado({ EVELYN_FOLLOWUP: 'false' }), false);
  assert.equal(fu.followupLigado({}), true);
});

// ─── Instrução ─────────────────────────────────────────────────────────────

test('instrução da retomada: curta, sem cobrança, sem urgência, sem pré-consulta', () => {
  const i = ev.instrucaoFollowupConsultaEvelyn({ tipo: 'preco', toque: 1, max: 2, nome: 'Larah' });
  assert.match(i, /toque 1 de 2/);
  assert.match(i, /Larah/);
  assert.match(i, /Não cobre resposta/);
  assert.match(i, /vagas acabando/);
  assert.match(i, /pré-consulta/);
  assert.match(ev.instrucaoFollowupConsultaEvelyn({ tipo: 'preco', toque: 2, max: 2 }), /ÚLTIMA retomada/);
  const link = ev.instrucaoFollowupConsultaEvelyn({ tipo: 'link', toque: 1, max: 1, linkEnviado: true });
  assert.match(link, /se já tiver pago, é só avisar/);
  assert.match(link, /não mande de novo/);
});

// ─── Uma conversa de ponta a ponta (sem Redis, sem rede) ────────────────────

function cenario({ inbound = {}, history, elegibilidade = { allowed: true }, gerado, envioFalha = false, bloqueado = false } = {}) {
  const estado = { modo: 'consulta_evelyn', etapa: 'oferta', precoApresentado: true, nome: 'Larah', mensagensDoAgente: 2,
    ultimaRespostaEm: new Date(T0).toISOString(), ...inbound };
  const hist = history || [{ role: 'user', content: 'A mais de 20 anos' }, { role: 'assistant', content: 'O valor é R$ 600...' }];
  const log = { enviadas: [], apagadas: [], pedidos: [], gravadas: [] };
  fu.setFollowupEvelynTestDependencies({
    getConversationMode: async () => 'inbound',
    isHandedOff: async () => false,
    getInboundState: async () => ({ ...estado }),
    setInboundState: async (_p, patch) => { Object.assign(estado, patch); },
    getHistory: async () => hist,
    addMessage: async (_p, role, content) => { log.gravadas.push({ role, content }); },
    isBlocked: async () => bloqueado,
    verificarElegibilidade: async () => elegibilidade,
    safeDel: async (k) => { log.apagadas.push(k); },
    gerarFollowup: async (args) => {
      log.pedidos.push(args);
      return ev.normalizarRespostaConsultaEvelyn(JSON.stringify(gerado || {
        leadMessage: 'Larah, fiquei pensando no que você contou, de comer escondido há tanto tempo. Ficou alguma dúvida sobre a consulta com a Evelyn?',
        etapa: 'oferta', handoff: false,
      }), { linkEnviado: args.linkEnviado, precoApresentado: args.precoApresentado });
    },
    enviar: async (phone, texto) => { if (envioFalha) throw new Error('zapi fora'); log.enviadas.push({ phone, texto }); },
    agora: () => T0 + 21 * H,
  });
  return { estado, log };
}

test('retoma: gera com o contexto certo, envia, grava e conta o toque', async () => {
  const { estado, log } = cenario();
  try {
    const r = await fu.processarFollowupEvelyn('5581982929934');
    assert.equal(r.acao, 'enviado');
    assert.equal(log.enviadas.length, 1);
    assert.equal(log.pedidos[0].tipo, 'preco');
    assert.equal(log.pedidos[0].toque, 1);
    assert.equal(log.pedidos[0].nome, 'Larah');
    assert.equal(estado.followups, 1);
    assert.equal(estado.followupsTotal, 1);
    assert.equal(estado.mensagensDoAgente, 3);
    assert.deepEqual(log.gravadas, [{ role: 'assistant', content: log.enviadas[0].texto }]);
  } finally { fu.resetFollowupEvelynTestDependencies(); }
});

test('paciente ou já comprou no Hub: não retoma e sai da fila', async () => {
  const { estado, log } = cenario({ elegibilidade: { allowed: false, reason: 'patient' } });
  try {
    const r = await fu.processarFollowupEvelyn('5511997137366');
    assert.deepEqual(r, { acao: 'encerrar', motivo: 'patient' });
    assert.equal(log.enviadas.length, 0);
    assert.deepEqual(log.apagadas, ['evelyn_followup:5511997137366']);
    assert.equal(estado.followups, undefined);
  } finally { fu.resetFollowupEvelynTestDependencies(); }
});

test('Hub fora do ar não bloqueia (mesma política fail-open do SDR)', async () => {
  const { log } = cenario({ elegibilidade: { allowed: false, reason: 'hub_check_failed' } });
  try {
    assert.equal((await fu.processarFollowupEvelyn('5581982929934')).acao, 'enviado');
    assert.equal(log.enviadas.length, 1);
  } finally { fu.resetFollowupEvelynTestDependencies(); }
});

test('número bloqueado: nada sai', async () => {
  const { log } = cenario({ bloqueado: true });
  try {
    assert.equal((await fu.processarFollowupEvelyn('5581982929934')).motivo, 'bloqueado');
    assert.equal(log.enviadas.length, 0);
  } finally { fu.resetFollowupEvelynTestDependencies(); }
});

test('retomada que fura trava não sai, e o toque fica contado (sem repetir a cada 10 min)', async () => {
  const { estado, log } = cenario({ gerado: { leadMessage: 'Que tal uma pré-consulta gratuita antes?', etapa: 'oferta' } });
  try {
    const r = await fu.processarFollowupEvelyn('5581982929934');
    assert.equal(r.acao, 'falhou');
    assert.equal(r.motivo, 'ofereceu_pre_consulta');
    assert.equal(log.enviadas.length, 0);
    assert.equal(estado.followups, 1, 'o toque conta antes do envio');
  } finally { fu.resetFollowupEvelynTestDependencies(); }
});

test('retomada que vira handoff não sai (follow-up não passa a conversa)', async () => {
  const { log } = cenario({ gerado: { leadMessage: 'Vou pedir pra Karina falar com você.', etapa: 'oferta', handoff: true, handoffMotivo: 'fora_do_roteiro' } });
  try {
    assert.equal((await fu.processarFollowupEvelyn('5581982929934')).acao, 'falhou');
    assert.equal(log.enviadas.length, 0);
  } finally { fu.resetFollowupEvelynTestDependencies(); }
});

test('envio falhou: não grava no histórico e o toque fica contado', async () => {
  const { estado, log } = cenario({ envioFalha: true });
  try {
    assert.equal((await fu.processarFollowupEvelyn('5581982929934')).acao, 'falhou');
    assert.equal(log.gravadas.length, 0);
    assert.equal(estado.followups, 1);
  } finally { fu.resetFollowupEvelynTestDependencies(); }
});

test('a varredura não faz nada fora do horário da equipe nem desligada', async () => {
  let varreu = false;
  fu.setFollowupEvelynTestDependencies({ dentroDoHorario: () => false, safeKeys: async () => { varreu = true; return []; } });
  try {
    assert.deepEqual(await fu.verificarFollowupsEvelyn(), []);
    assert.equal(varreu, false);
  } finally { fu.resetFollowupEvelynTestDependencies(); }

  process.env.EVELYN_FOLLOWUP = 'false';
  fu.setFollowupEvelynTestDependencies({ dentroDoHorario: () => true, safeKeys: async () => { varreu = true; return []; } });
  try {
    await fu.verificarFollowupsEvelyn();
    assert.equal(varreu, false);
  } finally { delete process.env.EVELYN_FOLLOWUP; fu.resetFollowupEvelynTestDependencies(); }
});

test('a varredura pega a fila e trava cada número', async () => {
  const travas = [];
  const base = cenario();
  fu.setFollowupEvelynTestDependencies({
    getConversationMode: async () => 'inbound', isHandedOff: async () => false,
    getInboundState: async () => ({ ...base.estado }), setInboundState: async (_p, patch) => Object.assign(base.estado, patch),
    getHistory: async () => [{ role: 'assistant', content: 'O valor é R$ 600...' }],
    addMessage: async () => {}, isBlocked: async () => false, verificarElegibilidade: async () => ({ allowed: true }),
    safeDel: async () => {},
    gerarFollowup: async (a) => ev.normalizarRespostaConsultaEvelyn(JSON.stringify({ leadMessage: 'Ficou alguma dúvida?', etapa: 'oferta' }), a),
    enviar: async (phone) => { travas.push(`enviou ${phone}`); },
    agora: () => T0 + 21 * H,
    dentroDoHorario: () => true,
    preencherFila: async () => { travas.push('fila inicial'); },
    safeKeys: async () => ['evelyn_followup:5581982929934'],
    travarAbertura: async (p) => { travas.push(`trava ${p}`); return true; },
    destravarAbertura: async (p) => { travas.push(`solta ${p}`); },
  });
  try {
    const feitos = await fu.verificarFollowupsEvelyn();
    assert.equal(feitos.length, 1);
    assert.equal(feitos[0].acao, 'enviado');
    assert.deepEqual(travas, ['fila inicial', 'trava 5581982929934', 'enviou 5581982929934', 'solta 5581982929934']);
  } finally { fu.resetFollowupEvelynTestDependencies(); }
});

test('fila inicial que falha não derruba a varredura e é tentada de novo', async () => {
  let tentativas = 0;
  fu.setFollowupEvelynTestDependencies({
    dentroDoHorario: () => true,
    preencherFila: async () => { tentativas++; if (tentativas === 1) throw new Error("Stream isn't writeable"); },
    safeKeys: async () => [],
  });
  try {
    await fu.verificarFollowupsEvelyn();
    await fu.verificarFollowupsEvelyn();
    await fu.verificarFollowupsEvelyn();
    assert.equal(tentativas, 2, 'falhou na 1ª, deu certo na 2ª, e não roda mais');
  } finally { fu.resetFollowupEvelynTestDependencies(); }
});
