// Horário do SDR, num lugar só (antes a mesma regra estava copiada em 5
// arquivos).
//
// Duas coisas diferentes:
//   • dentroDoHorario(): janela da EQUIPE, seg–sex 8h–21h, sáb/dom 8h–17h.
//     Vale para tudo o que o SDR INICIA sozinho (primeiro contato, disparos,
//     cadência do quiz, follow-up) e para o handoff humano: mensagem não
//     pedida fora dela gera bloqueio e denúncia, e derruba o número.
//   • podeResponderAgora(): RESPOSTA a quem escreveu. Desde 27/11/2026 sai
//     24h; antes caía na fila até as 8h e a lead do anúncio das 22h esfriava.
//     SDR_RESPOSTA_24H=false volta ao comportamento antigo sem deploy de código.

function brasilia(agora = new Date()) {
  return new Date(agora.toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }));
}

export function dentroDoHorario(agora = new Date()) {
  const b = brasilia(agora);
  const hora = b.getHours();
  const fimDeSemana = b.getDay() === 0 || b.getDay() === 6;
  return hora >= 8 && hora < (fimDeSemana ? 17 : 21);
}

export function respostaLiberada24h(env = process.env) {
  return String(env.SDR_RESPOSTA_24H ?? '').trim().toLowerCase() !== 'false';
}

export function podeResponderAgora(agora = new Date(), env = process.env) {
  return respostaLiberada24h(env) || dentroDoHorario(agora);
}

/**
 * Linha de contexto para o agente quando ele responde fora da janela da
 * equipe. Sem isso, às 3h ele promete "a Karina já te chama" e ninguém chama.
 * Dentro da janela devolve '' (o prompt fica igual ao de antes).
 */
export function contextoHorario(agora = new Date()) {
  if (dentroDoHorario(agora)) return '';
  const b = brasilia(agora);
  const hh = String(b.getHours()).padStart(2, '0');
  const mm = String(b.getMinutes()).padStart(2, '0');
  const dias = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
  const volta = b.getHours() < 8 ? 'hoje a partir das 8h' : `amanhã (${dias[(b.getDay() + 1) % 7]}) a partir das 8h`;
  return [
    '',
    `HORÁRIO: agora são ${hh}:${mm} de ${dias[b.getDay()]} em Brasília, FORA do horário da equipe `
      + '(seg–sex 8h–21h, sáb/dom 8h–17h). Você pode conversar normalmente, mas nenhuma pessoa da equipe '
      + `está disponível agora. Se for passar a conversa para a equipe ou falar de agendamento, diga que a equipe `
      + `entra em contato ${volta}. Nunca diga que alguém vai chamar agora ou "em instantes".`,
  ].join('\n');
}

// ─── Janela segura: 9h às 20h, todo dia (Brasília) ─────────────────────────
//
// Regra do Felipe, 15/12/2026: nada que o sistema manda SOZINHO por causa de um
// deploy (recuperação de timers, jobs que acordam ao subir, fila) e nenhum
// envio em lote de script (retomada) sai fora das 9h às 20h. Mais estreita
// que a janela da equipe de propósito: é a janela de quem não pediu nada agora.

export const JANELA_SEGURA = Object.freeze({ inicio: 9, fim: 20 });

export function dentroDaJanelaSegura(agora = new Date()) {
  const hora = brasilia(agora).getHours();
  return hora >= JANELA_SEGURA.inicio && hora < JANELA_SEGURA.fim;
}

/**
 * Roda `fn` agora se estiver na janela segura; senão confere a cada minuto e
 * roda uma vez, quando ela abrir. Devolve true se rodou na hora.
 */
export function quandoNaJanelaSegura(fn, { rotulo = 'tarefa', agora = () => new Date(), intervaloMs = 60 * 1000 } = {}) {
  if (dentroDaJanelaSegura(agora())) { fn(); return true; }
  console.log(`⏸️ [janela] ${rotulo}: fora das ${JANELA_SEGURA.inicio}h às ${JANELA_SEGURA.fim}h, espera a janela abrir`);
  const t = setInterval(() => {
    if (!dentroDaJanelaSegura(agora())) return;
    clearInterval(t);
    console.log(`▶️ [janela] ${rotulo}: janela aberta, rodando`);
    fn();
  }, intervaloMs);
  return false;
}
