// Modo ruptura: quem toca em "Falar com a equipe" nos modelos da Ruptura.
// Travas e contrato sem LLM e sem rede. As três frases são as mesmas de
// aquisicao-table/src/ruptura.js (FRASES_RUPTURA), que monta o link do botão.

import test from 'node:test';
import assert from 'node:assert/strict';
import { detectarEntrada, FRASES_RUPTURA, FRASES } from '../src/inbound/entry.js';
import {
  violacaoRuptura, normalizarRespostaRuptura, linkRuptura, LINKS_RUPTURA,
  contextoRuptura, instrucaoPrimeiraRuptura, MOTIVO_COMPROU_RUPTURA,
  respostaSegura, casoCriticoRuptura, mostrouInteresse, anexarLink, RESPOSTAS_CRITICAS,
  MOTIVO_ACESSO_ANTERIOR, MOTIVO_PAGAMENTO,
} from '../src/inbound/ruptura.js';

const json = (o) => JSON.stringify({ nome: '', etapa: 'oferta', handoff: false, handoffMotivo: '', redflag: false, sdrBriefing: '', ...o });

test('as três frases do botão abrem o modo ruptura com o perfil certo', () => {
  for (const [perfil, frase] of Object.entries(FRASES_RUPTURA)) {
    const e = detectarEntrada({}, frase);
    assert.equal(e.match, true);
    assert.equal(e.origem, 'ruptura');
    assert.equal(e.perfil, perfil);
  }
  // Editada no celular, sem acento e com pontuação trocada: continua casando.
  assert.equal(detectarEntrada({}, 'oi quero saber mais sobre a ruptura!!').perfil, 'geral');
});

test('"A Primeira Ruptura" e as frases de captação não viram modo ruptura', () => {
  assert.equal(detectarEntrada({}, 'Quero saber mais sobre A Primeira Ruptura').match, false);
  for (const frase of Object.values(FRASES)) {
    assert.notEqual(detectarEntrada({}, frase).origem, 'ruptura');
  }
});

test('trava: só o link da página, e o do código só para quem fez o Protocolo Raiz', () => {
  assert.equal(violacaoRuptura(`Aqui está: ${linkRuptura('geral')}`, 'geral'), null);
  assert.equal(violacaoRuptura('Entra por https://www.evelynliu.com.br/ruptura', 'valor'), null);
  assert.equal(violacaoRuptura(`Aqui: ${LINKS_RUPTURA.pr}`, 'pr'), null);
  assert.equal(violacaoRuptura(`Aqui: ${LINKS_RUPTURA.pr}`, 'geral'), 'link_desconhecido');
  assert.equal(violacaoRuptura('Paga aqui: https://pay.cakto.com.br/xyz', 'pr'), 'link_desconhecido');
  assert.equal(violacaoRuptura('Usa o código JACOMECEI', 'valor'), 'cupom_indevido');
});

test('trava: só os valores da oferta, e R$ 297 só para o Protocolo Raiz', () => {
  assert.equal(violacaoRuptura('R$ 397 ou 12x de R$ 41,09. Depois de 22/12, R$ 497.', 'geral'), null);
  assert.equal(violacaoRuptura('Com o seu código sai por R$ 297, ou 12x de R$ 30,76.', 'pr'), null);
  assert.equal(violacaoRuptura('Sai por R$ 297.', 'geral'), 'valor_inventado');
  assert.equal(violacaoRuptura('Pra você faço por R$ 350.', 'pr'), 'valor_inventado');
  assert.equal(violacaoRuptura('Em 12x de R$ 49,70 depois de 22/12.', 'geral'), 'valor_inventado');
});

test('trava: nada de promessa de corpo nem de orientação de remédio', () => {
  assert.equal(violacaoRuptura('Muitas alunas perdem 5 kg na turma.'), 'promessa_ou_termo_proibido');
  assert.equal(violacaoRuptura('Você vai emagrecer sem sofrer.'), 'promessa_ou_termo_proibido');
  assert.equal(violacaoRuptura('Resultado garantido.'), 'promessa_ou_termo_proibido');
  assert.equal(violacaoRuptura('Dá pra diminuir a dose com o tempo.'), 'orientou_remedio');
  assert.equal(violacaoRuptura('Tem uma aula extra sobre a caneta, e a dose é sempre com o seu médico.'), null);
});

test('mensagem que fura trava não sai: vai a resposta segura com o link, SEM Karina', () => {
  const r = normalizarRespostaRuptura(json({ leadMessage: 'Pra você sai por R$ 297!' }), { perfil: 'geral' });
  assert.equal(r.leadMessage, respostaSegura('geral', false));
  assert.ok(r.leadMessage.includes(linkRuptura('geral')));
  assert.equal(r.handoff, false);
  assert.equal(r.violacao, 'valor_inventado');
  assert.equal(r.linkEnviado, true);

  const depois = normalizarRespostaRuptura(json({ leadMessage: 'Você vai emagrecer!' }), { perfil: 'pr', linkEnviado: true });
  assert.equal(depois.leadMessage, respostaSegura('pr', true));
  assert.ok(!depois.leadMessage.includes('http'), 'link já foi: não repete');
  assert.equal(depois.handoff, false);

  const handoffComum = normalizarRespostaRuptura(json({ leadMessage: 'A turma tem 30 vagas em R$ 350', handoff: true, handoffMotivo: 'fora_do_roteiro' }), { perfil: 'geral' });
  assert.equal(handoffComum.handoff, false, 'trava não empurra dúvida comum para a Karina');
});

test('"comprei" é handoff de compra mesmo sem a flag do modelo', () => {
  const r = normalizarRespostaRuptura(json({ leadMessage: 'Que bom! O acesso chega no seu e-mail.', etapa: 'comprou' }), { perfil: 'pr' });
  assert.equal(r.handoff, true);
  assert.equal(r.handoffMotivo, MOTIVO_COMPROU_RUPTURA);
});

test('link enviado marca a etapa e o estado', () => {
  const r = normalizarRespostaRuptura(json({ leadMessage: `Aqui está o link: ${linkRuptura('valor')}` }), { perfil: 'valor' });
  assert.equal(r.violacao, null);
  assert.equal(r.linkEnviado, true);
  assert.equal(r.etapa, 'link_enviado');
});

test('prometeu a equipe sem handoff: o código força o handoff', () => {
  const r = normalizarRespostaRuptura(json({ leadMessage: 'Vou confirmar com a equipe e te falo.' }), { perfil: 'geral' });
  assert.equal(r.handoff, true);
  assert.equal(r.handoffMotivo, 'fora_do_roteiro');
});

test('JSON inválido vira erro técnico, nunca mensagem', () => {
  const r = normalizarRespostaRuptura('não é json', { perfil: 'geral' });
  assert.equal(r.ok, false);
  assert.equal(r.leadMessage, '');
});

test('o contexto entrega o link e o código só para o perfil certo', () => {
  assert.match(contextoRuptura({ perfil: 'pr' }), /JACOMECEI/);
  assert.doesNotMatch(contextoRuptura({ perfil: 'geral' }), /JACOMECEI|297/);
  assert.doesNotMatch(contextoRuptura({ perfil: 'valor' }), /JACOMECEI|297/);
  assert.match(instrucaoPrimeiraRuptura({ mensagemDela: FRASES_RUPTURA.valor, perfil: 'valor' }), /utm_content=valor/);
});

// ─── 15/12/2026: caso crítico, link garantido, ex-pacientes ────────────────

test('caso crítico pela mensagem dela: só o que é da Karina', () => {
  // As frases reais da conversa de 14/12 (Protocolo Raiz sem a sessão).
  assert.equal(casoCriticoRuptura('oiii\nquero marcar a consulta  do curso que comprei\na sessão  individual\n?'), MOTIVO_ACESSO_ANTERIOR);
  assert.equal(casoCriticoRuptura('Mas ja paguei um e não  consegui marcar a consulta !'), MOTIVO_ACESSO_ANTERIOR);
  assert.equal(casoCriticoRuptura('Mas ja paguei e não  tive o que foi prometido'), MOTIVO_ACESSO_ANTERIOR);
  assert.equal(casoCriticoRuptura('comprei o livro e não recebi o acesso'), MOTIVO_ACESSO_ANTERIOR);
  assert.equal(casoCriticoRuptura('meu cartão foi recusado'), MOTIVO_PAGAMENTO);
  assert.equal(casoCriticoRuptura('quero meu dinheiro de volta'), MOTIVO_PAGAMENTO);
  assert.equal(casoCriticoRuptura('me cobraram duas vezes'), MOTIVO_PAGAMENTO);
  assert.equal(casoCriticoRuptura('quero falar com uma pessoa'), 'pediu_humano');
  assert.equal(casoCriticoRuptura('acabei de comprar! fiz o pix'), MOTIVO_COMPROU_RUPTURA);
  assert.equal(casoCriticoRuptura('comprei a turma'), MOTIVO_COMPROU_RUPTURA);

  // Dúvida normal: o agente responde sozinho.
  for (const t of [
    'Oi! Comprei o Protocolo Raiz e quero saber mais sobre A Ruptura.',
    'e se eu não gostar, tem reembolso?', 'dá pra parcelar?', 'aceita boleto?',
    'que horas é a aula?', 'fica gravado?', 'não recebi o link', 'quanto custa?',
    'ainda não comprei, tô pensando', 'quero marcar uma consulta com a Evelyn',
    'tem garantia?', 'as nutris ficam no grupo?',
  ]) assert.equal(casoCriticoRuptura(t), null, t);
});

test('caso crítico: o código passa para a Karina mesmo se o modelo tentou vender', () => {
  const r = normalizarRespostaRuptura(json({
    leadMessage: 'A sessão individual faz parte da Ruptura. Quer o link pra garantir sua vaga?', etapa: 'oferta',
  }), { perfil: 'pr', mensagemDela: 'Mas ja paguei e não  tive o que foi prometido' });
  assert.equal(r.handoff, true);
  assert.equal(r.handoffMotivo, MOTIVO_ACESSO_ANTERIOR);
  assert.equal(r.leadMessage, RESPOSTAS_CRITICAS[MOTIVO_ACESSO_ANTERIOR]);
  assert.ok(!r.leadMessage.includes('http'), 'sem link e sem venda em reclamação');
  assert.match(r.sdrBriefing, /não  tive o que foi prometido/);

  // O modelo já passou com o motivo certo: a mensagem dele fica.
  const m = 'Poxa, entendi. A Karina, da equipe, resolve o seu acesso e te chama de outro número.';
  const ok = normalizarRespostaRuptura(json({ leadMessage: m, handoff: true, handoffMotivo: MOTIVO_ACESSO_ANTERIOR }),
    { perfil: 'pr', mensagemDela: 'comprei o protocolo e não recebi nada' });
  assert.equal(ok.leadMessage, m);
});

test('dúvida normal não vai para a Karina', () => {
  for (const pergunta of ['fica gravado?', 'dá pra parcelar?', 'tem garantia?', 'aceita boleto?']) {
    const r = normalizarRespostaRuptura(json({ leadMessage: 'Fica sim, gravada até o fim da turma.', etapa: 'oferta' }),
      { perfil: 'geral', mensagemDela: pergunta });
    assert.equal(r.handoff, false, pergunta);
  }
});

test('link garantido: na etapa oferta sem link, o código anexa, uma vez só', () => {
  const r = normalizarRespostaRuptura(json({
    leadMessage: 'Fica gravada sim, até o fim da turma.\n\nQuer que eu te mande o link?', etapa: 'oferta',
  }), { perfil: 'pr', mensagemDela: 'fica gravado?' });
  assert.equal(r.linkAnexado, true);
  assert.ok(r.leadMessage.includes(LINKS_RUPTURA.pr));
  assert.doesNotMatch(r.leadMessage, /Quer que eu te mande o link\?/, 'a pergunta do link sai');
  assert.equal(r.etapa, 'link_enviado');
  assert.equal(r.linkEnviado, true);
  assert.equal(r.violacao, null);

  const depois = normalizarRespostaRuptura(json({ leadMessage: 'Toda segunda às 20h.', etapa: 'oferta' }),
    { perfil: 'pr', linkEnviado: true, mensagemDela: 'que horas?' });
  assert.equal(depois.leadMessage, 'Toda segunda às 20h.', 'não repete o link');
  assert.equal(depois.linkAnexado, false);
});

test('link garantido: interesse leva o link mesmo se o modelo marcou acolhimento', () => {
  const r = normalizarRespostaRuptura(json({ leadMessage: 'É R$ 397, ou 12x de R$ 41,09.', etapa: 'acolhimento' }),
    { perfil: 'valor', mensagemDela: 'quanto custa?' });
  assert.ok(r.leadMessage.includes(LINKS_RUPTURA.valor));
  assert.ok(mostrouInteresse('quero sim'));
  assert.ok(mostrouInteresse('como faço pra entrar?'));
  assert.ok(!mostrouInteresse('fica gravado?'));
});

test('link garantido: nunca em handoff, encerrada, red flag nem na primeira sem pedido', () => {
  const enc = normalizarRespostaRuptura(json({ leadMessage: 'Tudo bem! Se mudar de ideia, é só chamar.', etapa: 'encerrada' }),
    { perfil: 'geral', mensagemDela: 'agora não dá, obrigada' });
  assert.ok(!enc.leadMessage.includes('http'));
  const rf = normalizarRespostaRuptura(json({ leadMessage: 'Sinto muito que você esteja passando por isso.', redflag: true }),
    { perfil: 'geral', mensagemDela: 'não aguento mais' });
  assert.ok(!rf.leadMessage.includes('http'));
  const primeira = normalizarRespostaRuptura(json({ leadMessage: 'Oi! Que bom te ver por aqui.', etapa: 'acolhimento' }),
    { perfil: 'valor', primeira: true, mensagemDela: 'Oi! Quero saber mais sobre A Ruptura e as formas de pagamento.' });
  assert.ok(!primeira.leadMessage.includes('http'), 'primeira mensagem segue o prompt');
  assert.equal(anexarLink('Oi.', 'geral').endsWith(linkRuptura('geral')), true);
});

test('cliente da Table: o contexto proíbe falar do acompanhamento, sem status clínico', () => {
  const c = contextoRuptura({ perfil: 'geral', clienteTable: true });
  assert.match(c, /JÁ É OU JÁ FOI CLIENTE/);
  assert.doesNotMatch(c, /ativo|inativo|alta|clinical/i);
  assert.doesNotMatch(contextoRuptura({ perfil: 'geral' }), /CLIENTE/);
});

test('trava: palavras proibidas da marca', () => {
  for (const t of ['Isso é fome emocional.', 'Sem antes e depois.', 'Ajuda com o gatilho.', 'Nada de autossabotagem.', 'Fala de TCA.']) {
    assert.equal(violacaoRuptura(t), 'promessa_ou_termo_proibido', t);
  }
  assert.equal(violacaoRuptura('Tem garantia até 18/1 e você pode garantir sua vaga.'), null);
});

test('retomada: os textos passam nas travas e a reclamação não vende', async () => {
  const { textoRetomada, problemaDoTexto } = await import('../scripts/retomada-ruptura.js');
  for (const tipo of ['sem_resposta', 'followup', 'reclamacao']) {
    for (const perfil of ['pr', 'valor', 'geral']) {
      const t = textoRetomada({ tipo, perfil });
      assert.equal(problemaDoTexto(t, perfil), null, `${tipo}/${perfil}`);
    }
  }
  assert.match(textoRetomada({ tipo: 'sem_resposta', perfil: 'geral' }), /Desculpa a demora/);
  assert.ok(textoRetomada({ tipo: 'sem_resposta', perfil: 'geral' }).includes(linkRuptura('geral')));
  assert.ok(!textoRetomada({ tipo: 'reclamacao', perfil: 'pr' }).includes('http'));
  assert.ok(!/JACOMECEI|297/.test(textoRetomada({ tipo: 'followup', perfil: 'geral' })));
});

test('retomada oficial: prazo é o último momento das 9h às 20h dentro da janela de 24h', async () => {
  const { prazoOficial, textoRetomada, problemaDoTexto } = await import('../scripts/retomada-ruptura.js');
  const sp = (iso) => new Date(`${iso}-03:00`);
  const agora = sp('2026-12-15T06:30:00');
  assert.equal(prazoOficial(sp('2026-12-15T14:59:12'), agora).getTime(), sp('2026-12-15T14:59:12').getTime());
  assert.equal(prazoOficial(sp('2026-12-15T20:18:07'), agora).getTime(), sp('2026-12-15T20:00:00').getTime());
  assert.equal(prazoOficial(sp('2026-12-16T00:31:56'), agora).getTime(), sp('2026-12-15T20:00:00').getTime());
  assert.equal(prazoOficial(sp('2026-12-15T05:00:00'), agora), null);
  for (const tipo of ['oficial_pergunta_table', 'oficial_reagendar', 'oficial_saudade', 'oficial_coracoes', 'oficial_acolhimento']) {
    for (const perfil of ['pr', 'valor', 'geral']) assert.equal(problemaDoTexto(textoRetomada({ tipo, perfil }), perfil), null, `${tipo}/${perfil}`);
  }
  assert.doesNotMatch(textoRetomada({ tipo: 'oficial_acolhimento' }), /http|R\$|Ruptura/);
  assert.doesNotMatch(textoRetomada({ tipo: 'oficial_reagendar' }), /outro número|http/);
});
