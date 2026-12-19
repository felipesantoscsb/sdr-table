// src/index.js

import { handleIniciarAgendamento } from './agendamento/webhook.js';
import express from 'express';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { config } from '../config/index.js';
import { handleMakeLead } from './webhook/makeHandler.js';
import { handleQuizLead } from './webhook/quizHandler.js';
import { handleZapiMessage, processQueue } from './webhook/zapiHandler.js';
import { handleZapiInbound, processarFilaInbound, statusInbound } from './webhook/zapiInboundHandler.js';
import { inboundAtivo } from './inbound/handler.js';
import { inboundConfigStatus } from './zapi/senderInbound.js';
import { handleBackfill } from './inbound/backfill.js';
import { handleDiagnostico } from './inbound/diagnostico.js';
import { handlePaginaBio, startPaginaResgateJob } from './inbound/paginaResgate.js';
import { startFollowupEvelynJob } from './inbound/followupEvelyn.js';
import { iniciarJobConfirmacoes } from './agendamento/conversa.js';
import { handleRupturaOficial, startRupturaOficialJob } from './inbound/rupturaOficial.js';
import { numerosDaEquipe } from './inbound/comandos.js';
import { transcricaoDisponivel } from './inbound/transcricao.js';
import { LIMITES } from './inbound/guardas.js';
import { handleQuizPre } from './webhook/quizPreHandler.js';
import { handleDisparo, fireDossie, DOSSIE_WHATSAPP_ENABLED } from './disparos/handler.js';
import { gerarDossie } from './disparos/gerador.js';
import { handleTrack } from './webhook/trackHandler.js';
import { handleTicto } from './webhook/tictoHandler.js';
import { getPhonesWithQueue, getConversationMode } from './conversation/store.js';
import { quandoNaJanelaSegura } from './horario.js';
import {
  startQuizCadenceJob,
  handleQuizCadenceCancel,
  checkQuizCadence,
  clearPendingQuizCadence,
  QUIZ_CADENCE_ENABLED,
} from './quizCadence.js';
import { safeKeys, safeGet, safeSet, safeDel } from './redis.js';
import { getEvelynJourney,getEvelynJourneyMeta } from './evelyn/journey.js';
import { recoverPendingEvelynJourneys } from './evelyn/delivery.js';
import { registrarEventoEvelyn } from './hub/client.js';
const redisGet = safeGet; // alias para clareza no recovery

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = express();

app.use(express.json());

// Fotos da equipe
app.use('/fotos', express.static(join(__dirname, '../public/fotos')));

// Propostas e dossiês servidos na raiz (mesmo domínio raiz.evelynliu.com.br)
app.use('/', express.static(join(__dirname, '../public/planos')));

// Webhooks
app.post('/webhook/lead', handleMakeLead);
app.post('/webhook/quiz', handleQuizLead);
app.post('/webhook/zapi', handleZapiMessage);
// Segunda instância Z-API (a da satisfação): inbound de anúncio e story. Rota
// separada de propósito — o fluxo da Karina não muda em nada.
app.post('/webhook/zapi-inbound', handleZapiInbound);
// Backfill manual do funil, a partir do estado que já está no Redis. Seguro de
// rodar várias vezes: o event_id é determinístico e o Hub descarta repetição.
app.post('/webhook/inbound-backfill', handleBackfill);
app.post('/webhook/inbound-diagnostico', handleDiagnostico);
// Página de perguntas da bio (aquisicao-table /comece): respostas + telefone
// no clique, para o agente chamar se a mensagem não chegar.
app.post('/webhook/inbound/pagina', handlePaginaBio);
app.post('/webhook/quiz-pre', handleQuizPre);
app.post('/webhook/disparo', handleDisparo);
app.post('/webhook/ticto', handleTicto);
// Quatro webhooks saíram em 11/11/2026 com os workers que os chamavam no Hub:
// /webhook/campanha-registro, /webhook/reativacao, /webhook/confirmacao-preconsulta
// e /webhook/oferta. Eram as PORTAS DE ENTRADA desses fluxos — nada novo entra
// mais. O que conduz a CONVERSA (conduzirOferta, conduzirConfirmacao, modo
// 'reativacao' no zapiHandler) continua de pé: quem já estava no meio de uma
// dessas conversas segue atendido em vez de cair num modo sem tratamento.
// /webhook/checkout-recovery também saiu: RECOVERY_TOKEN nunca foi configurado
// neste serviço, então toda chamada já morria em 401.
app.post('/webhook/quiz-cadence/cancel', handleQuizCadenceCancel);
// Ruptura no número oficial: o Hub encaminha quem respondeu ao disparo.
app.post('/webhook/ruptura-oficial', handleRupturaOficial);
app.post('/webhook/agendamento/iniciar', handleIniciarAgendamento);
app.post('/webhook/evelyn-page-event',async(req,res)=>{const {slug,event_type}=req.body||{};const allowed=['evelyn_journey_opened','evelyn_journey_radar_viewed','evelyn_journey_90days_viewed','evelyn_journey_evelyn_viewed','evelyn_journey_investment_viewed','evelyn_journey_checkout_clicked'];if(!/^evelyn-[0-9a-f-]{36}$/.test(String(slug))||!allowed.includes(event_type))return res.status(400).json({ok:false});const meta=await getEvelynJourneyMeta(slug);if(!meta)return res.status(404).json({ok:false});res.json({ok:true});registrarEventoEvelyn({eventId:`${slug}:${event_type}`,eventType:event_type,phone:meta.phone,leadData:meta.leadData,payload:{journey_url:`${config.evelyn.journeyBaseUrl.replace(/\/$/,'')}/evelyn/${slug}`}}).catch(()=>{});});
app.get('/evelyn/exemplo',(req,res)=>res.redirect('/evelyn/exemplo/emocional'));
app.get('/evelyn/exemplo/:perfil',(req,res)=>{const allowed=new Set(['emocional','restricao','rotina']);if(!allowed.has(req.params.perfil))return res.status(404).send('Exemplo não encontrado');res.sendFile(join(__dirname,`../public/evelyn-exemplos/${req.params.perfil}.html`));});
app.get('/evelyn/:slug',async(req,res)=>{const html=await getEvelynJourney(req.params.slug);if(!html)return res.status(404).send('Jornada não encontrada ou expirada');res.type('html').send(html);});

// Track link (follow-up)
app.get('/track/:uuid', handleTrack);

// Dossiês personalizados — servidos via raiz.evelynliu.com.br/d/:slug
const DOSSIE_PERFIL_MAP = {
  E: 'emocional', R: 'restritiva', S: 'sobrevivencia', A: 'desconectada',
  emocional: 'emocional', restritiva: 'restritiva',
  sobrevivencia: 'sobrevivencia', desconectada: 'desconectada',
};
const DOSSIE_STATIC_SLUGS = {
  emocional: 'E',
  restritiva: 'R',
  sobrevivencia: 'S',
  desconectada: 'A',
};
app.get('/d/:slug', async (req, res) => {
  const { slug } = req.params;

  if (DOSSIE_STATIC_SLUGS[slug]) {
    const html = gerarDossie(DOSSIE_STATIC_SLUGS[slug], '', null, '', []);
    console.log(`[/d/:slug] ${slug} → dossiê padrão`);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.send(html);
  }

  // 1ª fonte: HTML completo no Redis (sobrevive a redeploys)
  let html = await safeGet(`dossie_html:${slug}`);
  if (html) {
    console.log(`[/d/:slug] ${slug} → servido do Redis`);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.send(html);
  }

  // metadados da lead (phone, perfil, nome)
  const raw = await safeGet(`dossie:${slug}`);
  if (!raw) return res.status(404).send('Dossiê não encontrado ou expirado');
  let meta;
  try { meta = JSON.parse(raw); } catch { return res.status(500).send('Erro interno'); }

  // 2ª fonte: arquivo gerado em disco (legado, pode ter sumido no redeploy)
  try {
    html = readFileSync(join(__dirname, '../public/planos', `${slug}.html`), 'utf-8');
    console.log(`[/d/:slug] ${slug} → servido do disco (legado)`);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.send(html);
  } catch { /* segue para fallback */ }

  // 3ª fonte (fallback): regenera o template do perfil com o nome da lead
  const perfilLetra = { emocional: 'E', restritiva: 'R', sobrevivencia: 'S', desconectada: 'A' }[
    DOSSIE_PERFIL_MAP[meta.perfil] || 'emocional'
  ];
  try {
    html = gerarDossie(perfilLetra, meta.nome || 'você', null, '', []);
    await safeSet(`dossie_html:${slug}`, html, 'EX', 7 * 24 * 60 * 60); // recacheia
    console.log(`[/d/:slug] ${slug} → regenerado via fallback (${meta.perfil})`);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.send(html);
  } catch {
    return res.status(404).send('Dossiê não encontrado ou expirado');
  }
});

// Health check. A configuração da 2ª instância Z-API aparece aqui porque a
// falha dela é SILENCIOSA: sem as variáveis, sendInboundMessage pula o envio
// com um warn no log e a lead do anúncio fica sem resposta nenhuma.
app.get('/health', (req, res) => {
  const { configured, missing } = inboundConfigStatus();
  res.json({
    status: 'ok',
    uptime: Math.floor(process.uptime()) + 's',
    inbound: {
      ativo: inboundAtivo(),
      zapi_configurado: configured,
      variaveis_faltando: missing,
      hub_secret: Boolean(process.env.HUB_WEBHOOK_SECRET || process.env.INTERNAL_WEBHOOK_SECRET),
      // Quantos números podem comandar. Se vier 1, só o SDR_PHONE comanda e
      // qualquer outro vê a própria mensagem virar conversa de lead.
      numeros_da_equipe: numerosDaEquipe().length,
      transcricao_audio: transcricaoDisponivel(),
      guardas: LIMITES,
      // Contadores do divisor de tráfego desde o último deploy. Sem telefone e
      // sem texto. A falha deste fluxo é muda: o número simplesmente para de
      // responder, e sem isso não dá para distinguir "não chegou mensagem" de
      // "chegou e eu decidi errado".
      ...statusInbound(),
    },
  });
});

// ─── Recovery de timers após redeploy ────────────────────────────────────────

const DOSSIE_STALE_MS = Number(process.env.DOSSIE_STALE_MS || 14 * 60 * 60 * 1000);

async function recoverPendingTimers() {
  const now = Date.now();
  let dossiesRecovered = 0;

  // ── Dossiês pendentes ──────────────────────────────────────────────────────
  const dossieKeys = await safeKeys('pending_dossie:*');
  for (const key of dossieKeys) {
    if (!DOSSIE_WHATSAPP_ENABLED) {
      await safeDel(key);
      continue;
    }

    const raw = await safeGet(key);
    if (!raw) continue;
    let pending;
    try { pending = JSON.parse(raw); } catch { continue; }

    const { phone, leadData, fire_at } = pending;
    if (!phone || !leadData) continue;

    const remaining = fire_at - now;
    const delay = remaining > 0 ? remaining : 0;

    // Dossiê atrasado demais (ex.: envio falhando por token expirado) perde o
    // sentido — descarta em vez de disparar tudo de uma vez após o conserto.
    if (remaining < -DOSSIE_STALE_MS) {
      await safeDel(key);
      console.warn(`🗑️ [recovery] Dossiê de ${leadData.nome} (${phone}) atrasado ${Math.round(-remaining / 3600000)}h — descartado`);
      continue;
    }

    if (remaining <= 0) {
      console.log(`⚡ [recovery] Dossiê para ${leadData.nome} (${phone}) — atrasado ${Math.round(-remaining / 60000)}min, disparando agora`);
    } else {
      console.log(`⏳ [recovery] Dossiê para ${leadData.nome} (${phone}) — reagendado em ${Math.round(delay / 60000)}min`);
    }

    setTimeout(() => fireDossie(leadData), delay);
    dossiesRecovered++;
  }

  // O follow-up 6h do quiz saiu em 11/11/2026: estava desligado por
  // FOLLOWUP_6H_ENABLED desde sempre e mandava pela Z-API do número comercial.
  // A cadência pós-quiz que sobrou é a de baixo, por template oficial.

  // ── Cadência oficial pós-quiz pendente ─────────────────────────────────────
  if (QUIZ_CADENCE_ENABLED) {
    await checkQuizCadence();
  } else {
    await clearPendingQuizCadence();
  }

  if (dossiesRecovered > 0) {
    console.log(`✅ [recovery] ${dossiesRecovered} dossiê(s) recuperado(s)`);
  } else {
    console.log('✅ [recovery] Nenhum timer pendente encontrado');
  }
}

app.listen(config.port, async () => {
  console.log(`
🚀 SDR WhatsApp rodando na porta ${config.port}

Endpoints:
  POST /webhook/lead     → Recebe leads do Make (formulário)
  POST /webhook/quiz     → Recebe leads do quiz (aquisicao-table)
  POST /webhook/zapi     → Recebe mensagens da Zapi (número da Karina)
  POST /webhook/zapi-inbound → Inbound de anúncio/story (2ª instância Z-API)
  POST /webhook/quiz-pre → Armazena dados do quiz
  POST /webhook/disparo  → Dispara dossiê personalizado
  POST /webhook/ticto    → Webhook de compras da Ticto
  POST /webhook/campanha-registro → Registra participante de campanha sazonal (Hub)
  POST /webhook/quiz-cadence/cancel → Cancela cadência pós-quiz
  POST /webhook/inbound/pagina → Respostas da página da bio (resgate se a mensagem não chegar)
  GET  /track/:uuid      → Link de rastreio do follow-up
  GET  /health           → Status do servidor
  GET  /:file            → Propostas e dossiês gerados
  GET  /fotos/:file      → Fotos da equipe
  `);

  // Tudo o que pode mandar mensagem SOZINHO ao subir (jobs, recuperação de
  // dossiê e de Jornada atrasados, fila) espera a janela segura, das 9h às
  // 20h (regra do Felipe, 15/12/2026): deploy de madrugada não dispara nada.
  // Depois de aberta, cada job segue a própria regra de horário de sempre.
  // Respostas a quem escreve continuam saindo na hora (webhook).
  let filaLiberada = false;
  const esvaziarFila = async () => {
    const phones = await getPhonesWithQueue();
    for (const phone of phones) {
      // A fila é compartilhada entre as duas instâncias, mas a resposta NÃO
      // pode ser: mensagem do inbound respondida pelo fluxo principal sairia
      // pelo número da Karina, que é justamente o que a separação evita.
      const modo = await getConversationMode(phone).catch(() => 'sdr');
      if (modo === 'inbound') await processarFilaInbound(phone);
      else await processQueue(phone);
    }
  };
  quandoNaJanelaSegura(() => {
    startQuizCadenceJob();
    startPaginaResgateJob();
    startFollowupEvelynJob();
    startRupturaOficialJob();
    recoverPendingTimers().catch(err => console.error('❌ Erro na recovery de timers:', err.message));
    recoverPendingEvelynJourneys().then(total=>console.log(`✅ [recovery] ${total} Jornada(s) Evelyn pendente(s)`)).catch(err=>console.error('❌ Erro na recovery Evelyn:',err.message));
    // Subiu fora da janela e a fila das 8h não rodou: esvazia agora.
    if (!filaLiberada) {
      filaLiberada = true;
      esvaziarFila().catch(err => console.error('❌ Erro na fila:', err.message));
    }
  }, { rotulo: 'jobs e recuperação da subida' });

  // Confirmação da véspera do agendamento direto. A própria varredura confere
  // flag, janela segura (9h–20h) e hora mínima; desligada, não faz nada.
  iniciarJobConfirmacoes();

  setInterval(async () => {
    const brasilia = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }));
    const hora = brasilia.getHours();
    const minuto = brasilia.getMinutes();
    // Fila diária às 9h (era 8h): dentro da janela segura.
    if (hora === 9 && minuto === 0) {
      filaLiberada = true;
      await esvaziarFila();
    }
  }, 60 * 1000);
});
