// Modo ruptura: quem toca em "Falar com a equipe" nos modelos da Ruptura.
// Travas e contrato sem LLM e sem rede. As três frases são as mesmas de
// aquisicao-table/src/ruptura.js (FRASES_RUPTURA), que monta o link do botão.

import test from 'node:test';
import assert from 'node:assert/strict';
import { detectarEntrada, FRASES_RUPTURA, FRASES } from '../src/inbound/entry.js';
import {
  violacaoRuptura, normalizarRespostaRuptura, linkRuptura, LINKS_RUPTURA,
  contextoRuptura, instrucaoPrimeiraRuptura, RESPOSTA_SEGURA, MOTIVO_COMPROU_RUPTURA,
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

test('mensagem que fura trava não sai: vai a resposta segura e a Karina assume', () => {
  const r = normalizarRespostaRuptura(json({ leadMessage: 'Pra você sai por R$ 297!' }), { perfil: 'geral' });
  assert.equal(r.leadMessage, RESPOSTA_SEGURA);
  assert.equal(r.handoff, true);
  assert.equal(r.handoffMotivo, 'fora_do_roteiro');
  assert.equal(r.violacao, 'valor_inventado');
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
