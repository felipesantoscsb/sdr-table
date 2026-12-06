// Página de perguntas da bio (/comece no aquisicao-table) → agente de inbound.
//
// A página não manda nada para servidor nenhum: monta a mensagem que a lead
// envia no WhatsApp. O contrato entre os dois repos é o TEXTO dessa mensagem,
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

export const EXEMPLO = [
  'Oi! Meu nome é Ana. Vim pela bio e quero saber mais sobre o acompanhamento da Table Clinic.',
  '',
  'Já tentei: dieta ou cortar carboidrato, nutricionista, terapia ou psiquiatra.',
  'O que mais pesa: como por ansiedade ou estresse.',
  'Com minhas palavras: chego em casa exausta e ataco a geladeira.',
  'Melhor horário: tarde ou noite, nos dias: segunda, quarta, sexta.',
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
  assert.deepEqual(r.turnos, ['tarde', 'noite']);
  assert.deepEqual(r.dias, ['seg', 'qua', 'sex']);
  assert.equal(r.nome, 'Ana');
  assert.equal(r.disponibilidadeCompleta, true);
  assert.equal(r.soNadaAinda, false);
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

  const h = extrairRespostasDaPagina('Melhor horário: manhã, nos dias: terça, quinta, sábado.');
  assert.deepEqual(h.turnos, ['manha']);
  assert.deepEqual(h.dias, ['ter', 'qui', 'sab']);
});

test('"qualquer dia" não vira "qualquer turno"', () => {
  const h = extrairRespostasDaPagina('Melhor horário: noite, nos dias: qualquer dia.');
  assert.deepEqual(h.turnos, ['noite']);
  assert.deepEqual(h.dias, ['qualquer']);
});

test('lê com acento comido, caixa trocada e emoji', () => {
  const r = extrairRespostasDaPagina('ja TENTEI: Jejum 🙃\nmelhor horario: Manha, nos dias: Segunda');
  assert.deepEqual(r.tentativas, ['jejum']);
  assert.deepEqual(r.turnos, ['manha']);
  assert.deepEqual(r.dias, ['seg']);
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

test('caminho: completa vai direto ao handoff; sem horário pergunta; nada ainda vai ao Protocolo', () => {
  const disp = (turnos, dias) => fundirDisponibilidadeInbound({}, { turnos, dias });
  const r = extrairRespostasDaPagina(EXEMPLO);
  assert.equal(caminhoDaPagina(r, disp(r.turnos, r.dias)), 'handoff');
  assert.equal(caminhoDaPagina(r, disp(['tarde'], [])), 'disponibilidade');

  const nada = extrairRespostasDaPagina('Já tentei: ainda não tentei nada.\nMelhor horário: manhã, nos dias: segunda.');
  assert.equal(caminhoDaPagina(nada, disp(nada.turnos, nada.dias), true), 'protocolo_raiz');
  // Chave desligada (INBOUND_NADA_AINDA_PROTOCOLO=false): segue para a agenda.
  assert.equal(caminhoDaPagina(nada, disp(nada.turnos, nada.dias), false), 'handoff');
});

test('o estado nasce com a disponibilidade que passa no gate de handoff', () => {
  const r = extrairRespostasDaPagina(EXEMPLO);
  const q = fundirQualificacaoInbound({}, { padrao: r.padrao, tentativas: r.tentativas, dor_texto: r.relato });
  const d = fundirDisponibilidadeInbound({}, { turnos: r.turnos, dias: r.dias, texto: r.horarioTexto });
  assert.equal(q.completa, true);
  assert.deepEqual(d.turnos, ['tarde', 'noite']);
  assert.deepEqual(d.dias, ['seg', 'qua', 'sex']);
});

test('instrução da primeira mensagem: não pergunta de novo e marca o handoff', () => {
  const i = instrucaoPrimeiraDaPagina({ mensagemDela: EXEMPLO, caminho: 'handoff', nome: 'Ana' });
  assert.match(i, /NÃO pergunte de novo/);
  assert.match(i, /HANDOFF PARA A KARINA/);
  assert.match(i, /handoff true/);
  assert.match(i, /ataco a geladeira/, 'o texto dela tem de chegar ao modelo');

  const p = instrucaoPrimeiraDaPagina({ mensagemDela: EXEMPLO, caminho: 'protocolo_raiz' });
  assert.match(p, /Protocolo Raiz/);
  assert.match(p, /preferir mesmo assim conversar/, 'a página promete a conversa: a porta fica aberta');
});

test('rodadas seguintes sabem que ela veio da página', () => {
  const ctx = contextoInbound({ origem: 'bio', qualificacao: {}, disponibilidade: {}, mensagensDoAgente: 1, veioDaPagina: true });
  assert.match(ctx, /PÁGINA DE PERGUNTAS DA BIO/);
  assert.match(ctx, /NÃO faça pergunta de qualificação/);
  const normal = contextoInbound({ origem: 'bio', qualificacao: {}, disponibilidade: {}, mensagensDoAgente: 1 });
  assert.doesNotMatch(normal, /PÁGINA DE PERGUNTAS/);
});
