// Hub → sdr-table: "comece o agendamento desta lead".
//
// Hoje o gatilho é o formulário pós-compra do Protocolo Raiz (decisão do
// Felipe, 19/12/2026, recesso da Karina): quem comprou e preencheu passa a ser
// chamado pelo agente no número principal, que oferece os horários da Elena e
// marca. O Hub chama na hora do formulário e repete a cada 10 minutos para o
// que ficou pendente (fora da janela, sdr fora do ar), até a resposta ser
// { ok:true, iniciado|ja } — por isso esta rota é idempotente.

import { normalizePhone } from '../conversation/store.js';
import { dentroDaJanelaSegura } from '../horario.js';
import { agendamentoAtivo, temAgendamento, iniciarAgendamento, agoraAgendamento } from './conversa.js';
import { preferenciasDoTexto } from './regras.js';

export async function handleIniciarAgendamento(req, res) {
  const secret = req.headers['x-webhook-secret'] || req.body?.secret;
  if (!process.env.WEBHOOK_SECRET || secret !== process.env.WEBHOOK_SECRET) {
    return res.status(401).json({ ok: false, error: 'Não autorizado' });
  }
  const b = req.body || {};
  const phone = normalizePhone(String(b.phone || ''));
  if (!phone) return res.status(400).json({ ok: false, error: 'phone obrigatório' });
  if (!agendamentoAtivo()) return res.json({ ok: false, motivo: 'desligado' });
  // O que o sistema manda sozinho sai só das 9h às 20h; o Hub tenta de novo.
  if (!dentroDaJanelaSegura(agoraAgendamento())) return res.json({ ok: false, motivo: 'fora_da_janela' });
  if (await temAgendamento(phone)) return res.json({ ok: true, ja: true });

  try {
    const r = await iniciarAgendamento({
      phone, canal: 'sdr', nome: b.nome || null,
      preferencias: preferenciasDoTexto(String(b.horario || '')),
      dadosLead: { source: b.source || 'pr_formulario', origin: b.origin || 'PR', email: b.email || null },
      tipoAbertura: b.abertura === 'pr' ? 'pr' : 'padrao',
    });
    console.log(`📅 [agendamento] iniciado pelo Hub para ${phone} (${b.source || 'pr_formulario'})`);
    return res.json({ ok: true, iniciado: true, ...r });
  } catch (err) {
    console.error(`❌ [agendamento] início pelo Hub falhou para ${phone}: ${err.message}`);
    return res.status(500).json({ ok: false, error: err.message });
  }
}
