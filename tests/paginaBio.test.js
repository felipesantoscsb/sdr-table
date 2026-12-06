// Página de perguntas da bio (/comece no aquisicao-table) → agente de inbound.
//
// A página monta a mensagem que a lead envia no WhatsApp (e manda a mesma
// mensagem, com o telefone, para o resgate). O contrato entre os dois repos é
// o TEXTO dessa mensagem,
// e o EXEMPLO abaixo é copiado, letra por letra, em
// aquisicao-table/tests/comecePagina.test.js, que confere que a página gera
// exatamente isto. Mudou o texto lá, muda aqui, senão a lead cai no fluxo
// antigo e o agente pergunta tudo de novo, em silêncio.

import test from 'node:test';
import assert from 'node:assert/strict';

process.env.ANTHROPIC_API_KEY ||= 'test';
process.env.ZAPI_INSTANCE_ID  ||= 'test';
process.env.ZAPI_TOKEN        ||= 'test';
process.env.ZAPI_CLIENT_TOKEN ||= 'test';
process.env.SDR_PHONE         ||= '5511999999999';
process.env.WEBHOOK_SECRET    ||= 'test';

const { detectarEntrada, extrairRespostasDaPagina } = await import('../src/inbound/entry.js');
const {
  fundirQualificacaoInbound, fundirDisponibilidadeInbound,
  instrucaoPrimeiraDaPagina, contextoInbound,
} = await import('../src/ai/anthropic.js');
const { caminhoDaPagina } = await import('../src/inbound/handler.js');
const resgate = await import('../src/inbound/paginaResgate.js');

export const EXEMPLO = [
  'Oi! Meu nome é Ana. Vim pela bio e quero saber mais sobre o acompanhamento da Table Clinic.',
  '',
  'Já tentei: dieta ou cortar carboidrato, nutricionista, terapia ou psiquiatra.',
  'O que mais pesa: como por ansiedade ou estresse.',
  'Com minhas palavras: chego em casa exausta e ataco a geladeira.',
].join('\n');

test('a mensagem da página entra no agente como bio', () => {
  const e = detectarEntrada({}, EXEMPLO);
  assert.equal(e.match, true);
  assert.equal(e.origem, 'bio', 'a página não pode mudar a origem do funil');
});

test('mensagem da página: cada resposta vira o código que o agente usa', () => {
  const r = extrairRespostasDaPagina(EXEMPLO);
  assert.deepEqual(r.tentativas, ['dieta', 'nutri', 'psi']);
  assert.equal(r.padrao, 'escape');
  assert.equal(r.relato, 'chego em casa exausta e ataco a geladeira.');
  assert.equal(r.nome, 'Ana');
  assert.equal(r.soNadaAinda, false);
  assert.equal(r.turnos, undefined, 'a página não pergunta horário');
});

test('todas as opções da página são reconhecidas', () => {
  // Os textos dos chips da página, um por um. Opção nova lá sem par aqui
  // some da qualificação sem erro nenhum.
  const tentativas = extrairRespostasDaPagina(
    'Já tentei: dieta ou cortar carboidrato, jejum, nutricionista, terapia ou psiquiatra, medicação para emagrecer, programa online ou coach.'
  ).tentativas;
  assert.deepEqual(tentativas, ['dieta', 'jejum', 'nutri', 'psi', 'remedio', 'coach']);

  const padroes = {
    'como por ansiedade ou estresse': 'escape',
    'fecho a boca e depois perco o controle': 'ciclo',
    'sinto culpa depois de comer': 'culpa',
    'não me reconheço no meu corpo': 'autoestima',
    'a rotina e o cansaço falam mais alto': 'rotina',
    'preciso cuidar da saúde por causa de um exame ou diagnóstico': 'saude',
  };
  for (const [texto, codigo] of Object.entries(padroes)) {
    assert.equal(extrairRespostasDaPagina(`O que mais pesa: ${texto}.`).padrao, codigo, texto);
  }

});

test('lê com acento comido, caixa trocada e emoji', () => {
  const r = extrairRespostasDaPagina('ja TENTEI: Jejum 🙃\no que MAIS pesa: Culpa');
  assert.deepEqual(r.tentativas, ['jejum']);
  assert.equal(r.padrao, 'culpa');
});

test('frase da bio sem respostas segue o fluxo antigo', () => {
  assert.equal(extrairRespostasDaPagina('Oi! Vim pela bio e quero saber mais sobre o acompanhamento da Table Clinic'), null);
  assert.equal(extrairRespostasDaPagina('Oi, tudo bem? Quero marcar: amanhã'), null);
});

test('"ainda não tentei nada" junto com outra opção vale a outra', () => {
  const r = extrairRespostasDaPagina('Já tentei: ainda não tentei nada, jejum.');
  assert.deepEqual(r.tentativas, ['jejum']);
  assert.equal(r.soNadaAinda, false);
  assert.equal(extrairRespostasDaPagina('Já tentei: ainda não tentei nada.').soNadaAinda, true);
});

test('caminho: nunca é handoff; com relato oferece, sem relato aprofunda, nada ainda vai ao Protocolo', () => {
  const q = (r) => fundirQualificacaoInbound({}, { padrao: r.padrao, tentativas: r.tentativas, dor_texto: r.relato });
  const r = extrairRespostasDaPagina(EXEMPLO);
  assert.equal(q(r).completa, true);
  assert.equal(caminhoDaPagina(r, q(r)), 'oferta');

  const semRelato = extrairRespostasDaPagina('Já tentei: jejum.\nO que mais pesa: sinto culpa depois de comer.');
  assert.equal(caminhoDaPagina(semRelato, q(semRelato)), 'aprofundar');

  const nada = extrairRespostasDaPagina('Já tentei: ainda não tentei nada.\nO que mais pesa: a rotina e o cansaço falam mais alto.');
  assert.equal(caminhoDaPagina(nada, q(nada), true), 'protocolo_raiz');
  // Chave desligada (INBOUND_NADA_AINDA_PROTOCOLO=false): segue a conversa.
  assert.equal(caminhoDaPagina(nada, q(nada), false), 'aprofundar');
});

test('primeira mensagem: não pergunta de novo, não faz handoff, não pede horário', () => {
  for (const caminho of ['oferta', 'aprofundar', 'protocolo_raiz']) {
    const i = instrucaoPrimeiraDaPagina({ mensagemDela: EXEMPLO, caminho, nome: 'Ana' });
    assert.match(i, /NÃO pergunte isso de novo/, caminho);
    assert.match(i, /Não pergunte horário/, caminho);
    assert.match(i, /handoff false/, caminho);
    assert.doesNotMatch(i, /handoff true/, caminho);
    assert.match(i, /ataco a geladeira/, 'o texto dela tem de chegar ao modelo');
  }
  assert.match(instrucaoPrimeiraDaPagina({ mensagemDela: EXEMPLO, caminho: 'oferta' }), /pré-consulta/);
  const p = instrucaoPrimeiraDaPagina({ mensagemDela: EXEMPLO, caminho: 'protocolo_raiz' });
  assert.match(p, /Protocolo Raiz/);
  assert.match(p, /preferir mesmo assim conversar/, 'a porta para a conversa fica aberta');
});

test('resgate: o agente chama primeiro, sabendo que a mensagem não chegou', () => {
  const i = instrucaoPrimeiraDaPagina({ mensagemDela: EXEMPLO, caminho: 'oferta', resgate: true });
  assert.match(i, /NÃO chegou até nós/);
  assert.match(i, /equipe da Evelyn Liu/);
  assert.doesNotMatch(instrucaoPrimeiraDaPagina({ mensagemDela: EXEMPLO, caminho: 'oferta' }), /NÃO chegou/);
});

test('rodadas seguintes sabem que ela veio da página', () => {
  const ctx = contextoInbound({ origem: 'bio', qualificacao: {}, disponibilidade: {}, mensagensDoAgente: 1, veioDaPagina: true });
  assert.match(ctx, /PÁGINA DE PERGUNTAS DA BIO/);
  assert.match(ctx, /NÃO pergunte isso de novo/);
  assert.match(ctx, /HANDOFF só quando ela quiser agendar e tiver dado turno e dias/);
  const normal = contextoInbound({ origem: 'bio', qualificacao: {}, disponibilidade: {}, mensagensDoAgente: 1 });
  assert.doesNotMatch(normal, /PÁGINA DE PERGUNTAS/);
});

// ─── Resgate: quem respondeu a página e não mandou a mensagem ────────────────

function redisFalso() {
  const m = new Map();
  return {
    m,
    safeGet: async (key) => (m.has(key) ? m.get(key) : null),
    safeSet: async (key, v) => { m.set(key, v); return 'OK'; },
    safeDel: async (key) => { m.delete(key); return 1; },
    safeKeys: async (padrao) => [...m.keys()].filter(x => x.startsWith(padrao.replace('*', ''))),
  };
}

function cenario({ conversa = new Set(), horario = true } = {}) {
  const r = redisFalso();
  const chamadas = [];
  let agora = Date.UTC(2026, 11, 7, 14, 0);
  resgate.setPaginaResgateTestDependencies({
    ...r,
    temConversaInbound: async (p) => conversa.has(p),
    isBlocked: async () => false,
    dentroDoHorario: () => horario,
    travarAbertura: async () => true,
    destravarAbertura: async () => {},
    iniciarInbound: async (args) => { chamadas.push(args); return { ok: true }; },
    agora: () => agora,
  });
  return { r, chamadas, avancar: (min) => { agora += min * 60 * 1000; } };
}

test('resgate: sem mensagem em 15 min, o agente chama uma vez, como bio', async () => {
  const c = cenario();
  const reg = await resgate.registrarPaginaPendente({ telefone: '5511988887777', mensagem: EXEMPLO });
  assert.equal(reg.agendado, true);

  c.avancar(10); await resgate.verificarResgates();
  assert.equal(c.chamadas.length, 0, 'antes do prazo não chama');

  c.avancar(6); await resgate.verificarResgates();
  assert.equal(c.chamadas.length, 1);
  assert.deepEqual(
    { phone: c.chamadas[0].phone, origem: c.chamadas[0].origem, resgatePagina: c.chamadas[0].resgatePagina },
    { phone: '5511988887777', origem: 'bio', resgatePagina: true },
  );
  assert.equal(c.chamadas[0].mensagemOriginal, EXEMPLO);

  await resgate.verificarResgates();
  assert.equal(c.chamadas.length, 1, 'não repete');
  resgate.resetPaginaResgateTestDependencies();
});

test('resgate: a mensagem chegou, inclusive de outro número, e ninguém é chamado', async () => {
  const c = cenario();
  await resgate.registrarPaginaPendente({ telefone: '5511988887777', mensagem: EXEMPLO });
  await resgate.limparPaginaPendente('5511900001111', `${EXEMPLO}\n`);
  c.avancar(30); await resgate.verificarResgates();
  assert.equal(c.chamadas.length, 0);
  resgate.resetPaginaResgateTestDependencies();
});

test('resgate: fora da janela da equipe espera, e conversa aberta cancela', async () => {
  const conversa = new Set();
  const c = cenario({ conversa, horario: false });
  await resgate.registrarPaginaPendente({ telefone: '5511988887777', mensagem: EXEMPLO });
  c.avancar(20); await resgate.verificarResgates();
  assert.equal(c.chamadas.length, 0, 'fora do horário não chama');
  assert.equal(c.r.m.has('inbound_pagina:5511988887777'), true, 'mas a pendência fica');

  conversa.add('5511988887777');
  await resgate.verificarResgates();
  assert.equal(c.r.m.has('inbound_pagina:5511988887777'), false);
  resgate.resetPaginaResgateTestDependencies();
});

test('resgate: recusa o que não veio da página e telefone sem DDD', async () => {
  cenario();
  assert.equal((await resgate.registrarPaginaPendente({ telefone: '5511988887777', mensagem: 'oi' })).ok, false);
  assert.equal((await resgate.registrarPaginaPendente({ telefone: '988887777', mensagem: EXEMPLO })).ok, false);
  resgate.resetPaginaResgateTestDependencies();
});

test('resgate: guarda a origem da frase (site, blog), não só bio', async () => {
  const c = cenario();
  const doBlog = EXEMPLO.replace('Vim pela bio', 'Vim pelo blog');
  assert.equal(detectarEntrada({}, doBlog).origem, 'blog');
  await resgate.registrarPaginaPendente({ telefone: '5511988887777', mensagem: doBlog });
  c.avancar(20); await resgate.verificarResgates();
  assert.equal(c.chamadas[0].origem, 'blog');
  assert.equal(extrairRespostasDaPagina(doBlog).padrao, 'escape');
  resgate.resetPaginaResgateTestDependencies();
});
