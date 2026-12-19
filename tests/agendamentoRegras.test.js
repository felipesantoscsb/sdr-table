// Agendamento direto: regras puras e textos (sem rede, sem Redis, sem modelo).
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.ANTHROPIC_API_KEY ||= 'test';
process.env.ZAPI_INSTANCE_ID ||= 'test';
process.env.ZAPI_TOKEN ||= 'test';
process.env.ZAPI_CLIENT_TOKEN ||= 'test';
process.env.SDR_PHONE ||= '5511977130088';
process.env.WEBHOOK_SECRET ||= 'test';

const R = await import('../src/agendamento/regras.js');
const T = await import('../src/agendamento/textos.js');
const { montarPedido } = await import('../src/agendamento/classificador.js');

const brt = (ymd, hm) => new Date(`${ymd}T${hm}:00-03:00`).toISOString();

test('flag: ligado por padrão, só AGENDAMENTO_DIRETO=false desliga; confirmação segue a flag', () => {
  assert.equal(R.agendamentoDiretoLigado({}), true);
  assert.equal(R.agendamentoDiretoLigado({ AGENDAMENTO_DIRETO: 'TRUE' }), true);
  assert.equal(R.agendamentoDiretoLigado({ AGENDAMENTO_DIRETO: 'False' }), false);
  assert.equal(R.confirmacaoLigada({ AGENDAMENTO_DIRETO: 'true' }), true);
  assert.equal(R.confirmacaoLigada({ AGENDAMENTO_DIRETO: 'true', AGENDAMENTO_CONFIRMACAO: 'false' }), false);
  assert.equal(R.confirmacaoLigada({ AGENDAMENTO_DIRETO: 'false', AGENDAMENTO_CONFIRMACAO: 'true' }), false);
  assert.equal(R.confirmacaoLigada({}), true);
});

test('recesso da Karina: 19/12 a 10/01 (volta em 11/01), em horário de Brasília', () => {
  assert.equal(R.emRecesso(new Date(brt('2026-12-18', '23:59')), {}), false);
  assert.equal(R.emRecesso(new Date(brt('2026-12-19', '00:01')), {}), true);
  assert.equal(R.emRecesso(new Date(brt('2027-01-10', '23:00')), {}), true);
  assert.equal(R.emRecesso(new Date(brt('2027-01-11', '08:00')), {}), false);
  assert.equal(R.emRecesso(new Date(brt('2026-12-16', '10:00')), { AGENDAMENTO_RECESSO: '2026-12-16..2026-12-17' }), true);
});

test('fallback humano: Karina trabalhando = só ela; recesso = Elena + Felipe; técnico sempre leva o Felipe', () => {
  const base = { karina: '5511977130088', elena: '5511900000001' };
  const hoje = new Date(brt('2026-12-15', '10:00'));
  const natal = new Date(brt('2026-12-26', '10:00'));
  assert.deepEqual(R.destinosHumanos({ ...base, agora: hoje, env: {} }), ['5511977130088']);
  assert.deepEqual(R.destinosHumanos({ ...base, tipo: 'tecnico', agora: hoje, env: {} }), ['5511977130088', '5511918253788']);
  assert.deepEqual(R.destinosHumanos({ ...base, agora: natal, env: {} }), ['5511900000001', '5511918253788']);
  assert.deepEqual(R.destinosHumanos({ karina: base.karina, elena: null, agora: natal, env: {} }), ['5511918253788'],
    'sem o número da Elena, o Felipe recebe');
});

test('rótulos em português no fuso de Brasília', () => {
  assert.equal(R.rotuloOpcao(brt('2026-12-16', '14:00')), 'quarta, 16/12, às 14h');
  assert.equal(R.rotuloLongo(brt('2026-12-21', '09:00')), 'segunda-feira, 21/12, às 9h');
  assert.equal(R.rotuloRelativo(brt('2026-12-16', '14:00'), new Date(brt('2026-12-15', '10:00'))), 'amanhã, quarta-feira (16/12), às 14h');
});

test('preferência do texto livre do SDR', () => {
  assert.deepEqual(R.preferenciasDoTexto('terça ou quinta à tarde'), { dias: ['ter', 'qui'], turnos: ['tarde'], qualquer: false });
  assert.deepEqual(R.preferenciasDoTexto('só depois das 18h'), { dias: [], turnos: ['noite'], qualquer: false });
  assert.deepEqual(R.preferenciasDoTexto('qualquer horário'), { dias: [], turnos: [], qualquer: true });
  // 15/12/2026 é terça (BRT); "amanhã" não pode virar "manhã".
  const terca = new Date('2026-12-15T23:30:00-03:00');
  assert.deepEqual(R.preferenciasDoTexto('amanhã à tarde', terca), { dias: ['qua'], turnos: ['tarde'], qualquer: false });
  assert.deepEqual(R.preferenciasDoTexto('depois de amanhã de manhã', terca).dias, ['qui']);
  assert.deepEqual(R.preferenciasDoTexto('tanto faz', terca), { dias: [], turnos: [], qualquer: true });
  assert.deepEqual(R.preferenciasDoInbound({ turnos: ['manha'], dias: ['seg', 'xx'] }), { dias: ['seg'], turnos: ['manha'] });
});

test('escolha inequívoca sem modelo: número, emoji, "opção 2", ordinal; hora não é opção', () => {
  assert.equal(R.opcaoEscolhida('2', 3), 2);
  assert.equal(R.opcaoEscolhida(' 3. ', 3), 3);
  assert.equal(R.opcaoEscolhida('opção 1', 3), 1);
  assert.equal(R.opcaoEscolhida('2️⃣', 3), 2);
  assert.equal(R.opcaoEscolhida('pode ser a 2', 3), 2);
  assert.equal(R.opcaoEscolhida('a terceira', 3), 3);
  assert.equal(R.opcaoEscolhida('a segunda', 3), null, 'segunda também é dia: fica com o modelo');
  assert.equal(R.opcaoEscolhida('4', 3), null, 'fora da lista');
  assert.equal(R.opcaoEscolhida('às 14h', 3), null);
  assert.equal(R.opcaoEscolhida('1 ou 2', 3), null);
  assert.equal(R.opcaoEscolhida('nenhum, tem 2 da tarde na sexta?', 3), null);
  assert.equal(R.opcaoEscolhida('segunda-feira', 3), null, 'segunda o dia não é a segunda opção');
});

test('confirmação inequívoca: "sim", "confirmo"; nada com "não", remarcar ou pergunta', () => {
  for (const t of ['Sim', 'sim!', 'Confirmo', 'confirmado 🙏', 'pode confirmar', '👍', 'ok, estarei lá']) assert.equal(R.confirmacaoInequivoca(t), true, t);
  for (const t of ['não vou poder', 'sim, mas posso remarcar?', 'confirma o horário?', 'consigo trocar pra tarde', 'tive um imprevisto', 'sim, mas queria saber o valor']) assert.equal(R.confirmacaoInequivoca(t), false, t);
});

test('classificação do modelo fora do formato vira "outro"', () => {
  const V = { dias: [], turnos: [] };
  assert.deepEqual(R.normalizarClassificacao('oferta', { acao: 'escolheu', opcao: 2 }, 3), { acao: 'escolheu', opcao: 2, ...V });
  assert.deepEqual(R.normalizarClassificacao('oferta', { acao: 'escolheu', opcao: 5 }, 3), { acao: 'outro', opcao: null });
  assert.deepEqual(R.normalizarClassificacao('confirmacao', { acao: 'escolheu', opcao: 1 }, 0), { acao: 'outro', opcao: null, ...V });
  assert.deepEqual(R.normalizarClassificacao('agendado', { acao: 'agradecimento' }), { acao: 'agradecimento', opcao: null, ...V });
  assert.deepEqual(R.normalizarClassificacao('remarcacao', { acao: 'outros_horarios' }), { acao: 'outros_horarios', opcao: null, ...V });
  assert.deepEqual(R.normalizarClassificacao('oferta', { acao: 'outros_horarios', dias: ['qui', 'xyz'], turnos: ['manha', 'madrugada'] }),
    { acao: 'outros_horarios', opcao: null, dias: ['qui'], turnos: ['manha'] });
});

test('aceite de um horário único: "pode ser", "sim", "fechado"; nada com "não", "mas" ou pergunta', () => {
  for (const t of ['pode ser', 'Pode ser sim!', 'sim', 'fechado', 'perfeito 😊', 'bora', 'ok', 'ótimo', 'pode marcar']) assert.equal(R.aceitouHorario(t), true, t);
  for (const t of ['não posso', 'pode ser, mas prefiro de manhã', 'pode ser às 16h?', 'melhor quinta', 'outro horário']) assert.equal(R.aceitouHorario(t), false, t);
});

test('pedido ao classificador leva as opções numeradas e a resposta', () => {
  const p = montarPedido({ etapa: 'oferta', mensagem: 'a de quarta', opcoes: [brt('2026-12-16', '14:00'), brt('2026-12-17', '09:00')] });
  assert.match(p, /1\. quarta, 16\/12, às 14h/);
  assert.match(p, /2\. quinta, 17\/12, às 9h/);
  assert.match(p, /a de quarta/);
});

test('textos: oferta de um horário só, e numerada se vier mais de um', () => {
  const um = T.textoOferta({ nome: 'maria silva', opcoes: [brt('2026-12-16', '14:00')] });
  assert.match(um, /^Que bom, Maria!/);
  assert.match(um, /A Elena tem horário \*quarta-feira, 16\/12, às 14h\*\. Pode ser\?/);
  assert.doesNotMatch(um, /1️⃣/);
  assert.match(T.textoOutrasOpcoes({ opcoes: [brt('2026-12-17', '09:00')] }), /^Claro! Então que tal \*quinta-feira, 17\/12, às 9h\*\?/);
});

test('textos: oferta numerada, sem nome placeholder, e véspera com jornada e Meet', () => {
  const o = T.textoOferta({ nome: 'maria silva', opcoes: [brt('2026-12-16', '14:00'), brt('2026-12-17', '09:00')] });
  assert.match(o, /^Que bom, Maria!/);
  assert.match(o, /1️⃣ quarta, 16\/12, às 14h\n2️⃣ quinta, 17\/12, às 9h/);
  assert.match(o, /Elena/);
  assert.doesNotMatch(T.textoOferta({ nome: 'Lead inbound', opcoes: [brt('2026-12-16', '14:00')] }), /Lead/);
  assert.match(T.textoOferta({ nome: 'Ana', opcoes: [brt('2026-12-16', '14:00')], casouPreferencia: false }), /Nesse período a agenda da Elena já está cheia/);
  const v = T.textoConfirmacaoVespera({
    nome: 'Ana', inicio: brt('2026-12-16', '14:00'), jornadaUrl: 'https://crm.tableclinic.com.br/jornada/ana-x',
    meetLink: 'https://meet.google.com/abc', agora: new Date(brt('2026-12-15', '10:00')),
  });
  assert.match(v, /amanhã, quarta-feira \(16\/12\), às 14h/);
  assert.match(v, /jornada\/ana-x/);
  assert.match(v, /meet\.google\.com\/abc/);
  assert.doesNotMatch(T.textoConfirmacaoVespera({ nome: 'Ana', inicio: brt('2026-12-16', '14:00') }), /undefined|null/);
  assert.match(T.textoAgendado({ nome: 'Ana', inicio: brt('2026-12-16', '14:00') }), /link da chamada eu te mando na véspera/);
});
