import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dentroDoHorario, podeResponderAgora, respostaLiberada24h, contextoHorario } from '../src/horario.js';

// Horários em Brasília (UTC-3, sem horário de verão).
const sp = (iso) => new Date(`${iso}-03:00`);
const ler = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('janela da equipe: seg–sex 8h–21h, sáb/dom 8h–17h', () => {
  assert.equal(dentroDoHorario(sp('2026-11-27T07:59:00')), false); // sexta
  assert.equal(dentroDoHorario(sp('2026-11-27T08:00:00')), true);
  assert.equal(dentroDoHorario(sp('2026-11-27T20:59:00')), true);
  assert.equal(dentroDoHorario(sp('2026-11-27T21:00:00')), false);
  assert.equal(dentroDoHorario(sp('2026-11-28T16:59:00')), true);  // sábado
  assert.equal(dentroDoHorario(sp('2026-11-28T17:00:00')), false);
  assert.equal(dentroDoHorario(sp('2026-11-29T18:00:00')), false); // domingo
});

test('resposta a quem escreveu sai 24h; SDR_RESPOSTA_24H=false volta à janela', () => {
  const madrugada = sp('2026-11-27T03:10:00');
  assert.equal(respostaLiberada24h({}), true);
  assert.equal(podeResponderAgora(madrugada, {}), true);
  assert.equal(podeResponderAgora(madrugada, { SDR_RESPOSTA_24H: 'false' }), false);
  assert.equal(podeResponderAgora(madrugada, { SDR_RESPOSTA_24H: ' FALSE ' }), false);
  assert.equal(podeResponderAgora(sp('2026-11-27T10:00:00'), { SDR_RESPOSTA_24H: 'false' }), true);
});

test('contexto para o agente: vazio na janela; fora dela diz a hora e quando a equipe volta', () => {
  assert.equal(contextoHorario(sp('2026-11-27T10:00:00')), '');
  const noite = contextoHorario(sp('2026-11-27T22:15:00'));
  assert.match(noite, /22:15 de sexta/);
  assert.match(noite, /amanhã \(sábado\) a partir das 8h/);
  assert.match(noite, /Nunca diga que alguém vai chamar agora/);
  assert.match(contextoHorario(sp('2026-11-28T03:00:00')), /hoje a partir das 8h/);
  assert.match(contextoHorario(sp('2026-11-29T18:30:00')), /amanhã \(segunda\)/);
});

test('só a resposta foi liberada: primeiro contato, disparos e cadência seguem na janela', () => {
  const zapi = ler('src/webhook/zapiHandler.js');
  assert.match(zapi, /if \(!podeResponderAgora\(\)\) \{\s*console\.log\(`⏰ Fora do horário — enfileirando mensagem/);
  // ativação pós-quiz (primeiro contato) continua na janela
  assert.match(zapi, /if \(!dentroDoHorario\(\)\) \{\s*await enqueueMessage\(phone, `__PRIMEIRA_MENSAGEM__/);
  assert.match(ler('src/webhook/makeHandler.js'), /if \(!dentroDoHorario\(\)\) \{/);
  assert.match(ler('src/disparos/handler.js'), /if \(dentroDoHorario\(\)\) \{/);
  assert.match(ler('src/quizCadence.js'), /if \(!dentroDoHorario\(\)\) continue;/);
  for (const f of ['src/webhook/zapiHandler.js', 'src/webhook/zapiInboundHandler.js', 'src/webhook/makeHandler.js', 'src/disparos/handler.js', 'src/quizCadence.js']) {
    assert.ok(!/function dentroDoHorario/.test(ler(f)), `${f} voltou a ter cópia própria da janela`);
  }
  // o agente recebe o contexto de horário nos dois prompts de conversa
  const ai = ler('src/ai/anthropic.js');
  assert.match(ai, /content: contextPrompt \+ contextoHorario\(\) \+ retryInstruction/);
  assert.match(ai, /'Devolva o estado CUMULATIVO[^\n]*\n\s*contextoHorario\(\),/);
});

test('janela segura (deploy e envio em lote): 9h às 20h, todo dia', async () => {
  const { dentroDaJanelaSegura, quandoNaJanelaSegura } = await import('../src/horario.js');
  assert.equal(dentroDaJanelaSegura(sp('2026-12-15T06:00:00')), false);
  assert.equal(dentroDaJanelaSegura(sp('2026-12-15T08:59:00')), false);
  assert.equal(dentroDaJanelaSegura(sp('2026-12-15T09:00:00')), true);
  assert.equal(dentroDaJanelaSegura(sp('2026-12-15T19:59:00')), true);
  assert.equal(dentroDaJanelaSegura(sp('2026-12-15T20:00:00')), false);
  assert.equal(dentroDaJanelaSegura(sp('2026-12-20T10:00:00')), true); // domingo

  // Fora da janela: não roda; roda uma vez quando ela abre.
  let agora = sp('2026-12-15T06:00:00');
  let rodou = 0;
  assert.equal(quandoNaJanelaSegura(() => { rodou++; }, { agora: () => agora, intervaloMs: 5 }), false);
  await new Promise(r => setTimeout(r, 30));
  assert.equal(rodou, 0);
  agora = sp('2026-12-15T09:01:00');
  await new Promise(r => setTimeout(r, 30));
  assert.equal(rodou, 1);
  await new Promise(r => setTimeout(r, 30));
  assert.equal(rodou, 1, 'roda uma vez só');
});

test('a subida não dispara nada fora da janela segura', () => {
  const idx = ler('src/index.js');
  const bloco = idx.slice(idx.indexOf('quandoNaJanelaSegura(() => {'));
  for (const chamada of ['startQuizCadenceJob()', 'startPaginaResgateJob()', 'startFollowupEvelynJob()', 'recoverPendingTimers()', 'recoverPendingEvelynJourneys()']) {
    assert.ok(bloco.includes(chamada), `${chamada} dentro da janela`);
    const usos = idx.match(new RegExp(`(?<!function )${chamada.replace(/[()]/g, '\\$&')}`, 'g')) || [];
    assert.equal(usos.length, 1, `${chamada} só é chamado ali`);
  }
  assert.match(idx, /hora === 9 && minuto === 0/);
});
