// Telemetria do agendamento direto para o Hub (resumo diário do agente).
//
// Fire-and-forget SEMPRE, como o funil do inbound: a conversa com a lead
// nunca espera nem quebra por causa do relatório. O event_id leva o instante
// do evento, então um reenvio manual do mesmo evento não conta duas vezes.

import axios from 'axios';
import { normalizePhone } from '../conversation/store.js';

const BASE = process.env.HUB_AGENDAMENTO_URL || 'https://crm.tableclinic.com.br/webhook/agendamento-direto';
const SECRET = process.env.HUB_WEBHOOK_SECRET || process.env.INTERNAL_WEBHOOK_SECRET;

/**
 * tipo: iniciado | pediu_preferencia | preferencia_respondida | ofertou |
 *       reofertou | agendou | remarcou | ja_agendada | humano | cancelou |
 *       confirmacao_enviada | confirmou | quer_remarcar
 */
export async function registrarEventoAgenda({ phone, tipo, canal = null, cardId = null, nome = null, detalhe = {}, quando = new Date() }) {
  if (!SECRET) return false;
  const tel = normalizePhone(String(phone || ''));
  const occurredAt = new Date(quando).toISOString();
  try {
    await axios.post(`${BASE}/evento`, {
      event_id: `ag:${tel}:${tipo}:${occurredAt}`,
      phone: tel, tipo, canal, card_id: cardId, nome, detalhe, occurred_at: occurredAt,
    }, { headers: { 'x-webhook-secret': SECRET }, timeout: 8_000 });
    return true;
  } catch (err) {
    console.warn(`[agendamento/evento] ${tipo} de ${tel} não registrado: ${err.message}`);
    return false;
  }
}
