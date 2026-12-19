// Cliente do agendamento direto no Hub (/webhook/agendamento-direto/*).
// URL padrão hardcoded + segredo com fallback, igual aos outros clientes do
// Hub: variável ausente no Railway não pode virar falha muda.

import axios from 'axios';

const BASE = (process.env.HUB_AGENDAMENTO_URL
  || 'https://crm.tableclinic.com.br/webhook/agendamento-direto').replace(/\/$/, '');

function segredo() {
  return process.env.HUB_WEBHOOK_SECRET || process.env.INTERNAL_WEBHOOK_SECRET;
}

/**
 * POST no Hub. 409 é resposta de negócio (horário tomado, já agendada...) e
 * volta como objeto; o resto (rede, 5xx, 401) lança.
 */
async function post(caminho, corpo, timeout = 20_000) {
  const s = segredo();
  if (!s) throw new Error('HUB_WEBHOOK_SECRET ausente');
  try {
    const res = await axios.post(`${BASE}/${caminho}`, corpo, {
      headers: { 'Content-Type': 'application/json', 'x-webhook-secret': s },
      timeout,
    });
    return res.data;
  } catch (err) {
    if (err.response?.status === 409) return { ok: false, ...(err.response.data || {}) };
    throw err;
  }
}

export const hubAgenda = {
  horarios: ({ preferencias = {}, excluir = [], n = 3 } = {}) => post('horarios', { preferencias, excluir, n }),
  reservar: (dados) => post('reservar', dados, 30_000),
  remarcar: ({ cardId, phone, inicio }) => post('remarcar', { card_id: cardId, phone, inicio }, 30_000),
  resposta: ({ cardId, phone, resposta }) => post('resposta', { card_id: cardId, phone, resposta }),
  confirmacoes: ({ data } = {}) => post('confirmacoes', data ? { data } : {}),
  confirmacaoEnviando: ({ cardId, appointmentDate }) => post('confirmacao-enviando', { card_id: cardId, appointment_date: appointmentDate }),
};
