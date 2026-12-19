// Agendamento direto: a conversa.
//
// Entra no lugar do handoff de agenda ("pronta para agendar"): em vez de
// avisar a Karina, o agente busca no Hub os horários da Elena, oferece, a lead
// escolhe e ele marca. Na véspera, manda a confirmação com o link da jornada e
// trata a resposta (confirmou, remarcar, cancelou).
//
// O estado vive em agendamento:<telefone> no Redis e é ele que roteia a
// resposta da lead para cá, nos DOIS números (inbound e SDR), antes de
// qualquer outro fluxo. Os textos são fixos (textos.js); o modelo só
// classifica a resposta (classificador.js). Qualquer coisa fora do roteiro vai
// para uma pessoa: a Karina, ou a Elena e o Felipe no recesso (regras.js).

import { safeGet, safeSet, safeDel } from '../redis.js';
import { normalizePhone, addMessage, setHandedOff } from '../conversation/store.js';
import { sendMessage } from '../zapi/sender.js';
import { sendInboundMessage } from '../zapi/senderInbound.js';
import { config } from '../../config/index.js';
import { dentroDaJanelaSegura } from '../horario.js';
import { hubAgenda } from './hub.js';
import { classificarResposta } from './classificador.js';
import { registrarEventoAgenda } from './eventos.js';
import {
  agendamentoDiretoLigado, confirmacaoLigada, emRecesso, destinosHumanos,
  opcaoEscolhida, confirmacaoInequivoca, aceitouHorario, preferenciasDoTexto, MAX_RODADAS, MAX_INDEFINIDAS, BRT_OFFSET_MS,
} from './regras.js';
import * as T from './textos.js';

const PREFIXO = 'agendamento:';
const TTL_SEG = 15 * 24 * 3600;
const CHAVE_ELENA = 'agendamento_cfg:nutri_whatsapp';

// ─── Dependências (trocáveis nos testes) ────────────────────────────────────

const producao = {
  hub: hubAgenda,
  classificar: classificarResposta,
  agora: () => new Date(),
  env: () => process.env,
  async enviar(canal, phone, texto, opcoes = {}) {
    if (canal === 'inbound') return sendInboundMessage(phone, texto, opcoes);
    return sendMessage(phone, texto, opcoes);
  },
  async avisar(destinos, texto) {
    for (const d of destinos) {
      try { await sendMessage(d, texto, { skipDelay: true }); }
      catch (err) { console.error(`[agendamento] aviso para ${d} falhou: ${err.message}`); }
    }
  },
  historico: (phone, papel, texto) => addMessage(phone, papel, texto).catch(() => {}),
  marcarHumano: (phone) => setHandedOff(phone).catch(() => {}),
  async lerEstado(phone) {
    const raw = await safeGet(PREFIXO + normalizePhone(phone));
    try { return raw ? JSON.parse(raw) : null; } catch { return null; }
  },
  salvarEstado: (phone, estado) => safeSet(PREFIXO + normalizePhone(phone), JSON.stringify(estado), 'EX', TTL_SEG),
  apagarEstado: (phone) => safeDel(PREFIXO + normalizePhone(phone)),
  evento: (dados) => { registrarEventoAgenda(dados).catch(() => {}); },
  lerConfig: (chave) => safeGet(chave),
  salvarConfig: (chave, valor) => safeSet(chave, valor),
};
let dep = { ...producao };
export function setAgendamentoTestDependencies(o = {}) { dep = { ...producao, ...o }; }
export function resetAgendamentoTestDependencies() { dep = { ...producao }; }

export function agendamentoAtivo() { return agendamentoDiretoLigado(dep.env()); }

/** Relógio do módulo (trocável nos testes). */
export function agoraAgendamento() { return dep.agora(); }

/** Esta lead está no meio de um agendamento? (decide a rota da resposta) */
export async function temAgendamento(phone) {
  if (!agendamentoAtivo()) return false;
  return !!(await dep.lerEstado(phone));
}

// ─── Utilitários ────────────────────────────────────────────────────────────

function registrar(estado, phone, tipo, detalhe = {}) {
  try {
    dep.evento({
      phone, tipo, canal: estado?.canal || null, cardId: estado?.cardId || null,
      nome: estado?.nome || null, detalhe, quando: dep.agora(),
    });
  } catch { /* telemetria nunca derruba a conversa */ }
}

async function falar(estado, phone, texto, opcoes = {}) {
  await dep.enviar(estado.canal, phone, texto, opcoes);
  await dep.historico(phone, 'assistant', texto);
  estado.ultimaDoAgente = texto;
}

async function whatsappDaElena(daResposta) {
  const env = dep.env();
  if (env.AGENDAMENTO_ELENA_PHONE) return env.AGENDAMENTO_ELENA_PHONE;
  if (daResposta) { await dep.salvarConfig(CHAVE_ELENA, daResposta).catch(() => {}); return daResposta; }
  return (await dep.lerConfig(CHAVE_ELENA).catch(() => null)) || null;
}

async function avisarHumano(estado, phone, { tipo = 'lead', rotulo, detalhe = null, textoDaLead = null }) {
  const agora = dep.agora();
  const recesso = emRecesso(agora, dep.env());
  const destinos = destinosHumanos({
    tipo, agora, env: dep.env(), karina: config.sdr.phone, elena: await whatsappDaElena(),
  });
  await dep.avisar(destinos, T.avisoHumano({
    rotulo, nome: estado.nome, phone, detalhe, textoDaLead, canal: estado.canal, recesso,
  }));
}

/** Avisa a Karina do que o agente fez sozinho (só enquanto ela trabalha). */
async function informarKarina(texto) {
  if (emRecesso(dep.agora(), dep.env())) return;
  await dep.avisar([config.sdr.phone], texto);
}

/**
 * Sai do automático: texto para a lead (se houver), aviso para a pessoa
 * certa, estado apagado e conversa marcada como humana.
 */
async function passarParaHumano(estado, phone, { textoLead = T.TEXTO_PASSA_EQUIPE, motivo = 'outro', ...aviso }) {
  registrar(estado, phone, 'humano', { motivo, etapa: estado.etapa, rotulo: aviso.rotulo });
  if (textoLead) await falar(estado, phone, textoLead).catch(err =>
    console.error(`[agendamento] texto de passagem falhou para ${phone}: ${err.message}`));
  await avisarHumano(estado, phone, aviso).catch(err =>
    console.error(`[agendamento] aviso humano falhou para ${phone}: ${err.message}`));
  await dep.apagarEstado(phone);
  await dep.marcarHumano(phone);
  console.log(`🙋 [agendamento] ${phone} passou para uma pessoa: ${aviso.rotulo}`);
  return { ok: true, humano: true };
}

async function buscarOpcoes(estado, { excluir = [] } = {}) {
  const r = await dep.hub.horarios({ preferencias: estado.preferencias || {}, excluir });
  if (r?.nutri_whatsapp) await whatsappDaElena(r.nutri_whatsapp);
  if (!r?.ok) throw Object.assign(new Error(`horarios: ${r?.motivo || 'sem resposta'}`), { tecnico: true });
  estado.ultimaBuscaCasou = r.casouOpcoes !== false;
  // Um horário por vez: o primeiro que o Hub escolheu. Se ela recusar, busca
  // de novo excluindo o que já foi oferecido.
  return { opcoes: (r.opcoes || []).slice(0, 1), casou: r.casouOpcoes !== false };
}

// ─── Início: no lugar do handoff de agenda ──────────────────────────────────

/**
 * @param {object} p
 * @param {'inbound'|'sdr'} p.canal   número em que a conversa está
 * @param {object} p.preferencias     { dias:['ter'], turnos:['tarde'] }
 * @param {object} p.dadosLead        { source, origin, email }
 * @returns {Promise<{ok:boolean, ofertou?:boolean, humano?:boolean}>}
 */
export async function iniciarAgendamento({ phone, canal = 'inbound', nome = null, preferencias = {}, dadosLead = {}, tipoAbertura = 'padrao' }) {
  const prefs = { dias: [...(preferencias?.dias || [])], turnos: [...(preferencias?.turnos || [])] };
  const estado = {
    etapa: 'oferta', canal, nome, preferencias: prefs, dadosLead, tipoAbertura,
    opcoes: [], oferecidos: [], rodadas: 0, indefinidas: 0,
    iniciadoEm: dep.agora().toISOString(),
  };
  registrar(estado, phone, 'iniciado', { origem: dadosLead?.source || null, preferencias: prefs });
  // Regra do Felipe (15/12): primeiro o dia da semana e o turno, depois a agenda.
  if (!prefs.dias.length || !prefs.turnos.length) {
    estado.etapa = 'preferencia';
    registrar(estado, phone, 'pediu_preferencia', { tinha: prefs });
    await dep.salvarEstado(phone, estado);
    await falar(estado, phone, T.textoPedePreferencia({ nome, preferencias: prefs, tipoAbertura }));
    await dep.salvarEstado(phone, estado);
    console.log(`📅 [agendamento] ${phone}: perguntou dia e turno (${canal})`);
    return { ok: true, perguntouPreferencia: true };
  }
  return ofertar(estado, phone);
}

/** Busca na agenda com a preferência que houver e manda as opções. */
async function ofertar(estado, phone, { jaApresentou = false } = {}) {
  let busca;
  try {
    busca = await buscarOpcoes(estado);
  } catch (err) {
    console.error(`[agendamento] horários indisponíveis para ${phone}: ${err.message}`);
    return passarParaHumano(estado, phone, {
      tipo: 'tecnico', motivo: 'tecnico', rotulo: '🔧 Não consegui ler a agenda da Elena no Hub — marque você',
      detalhe: `Erro: ${err.message}`, textoLead: T.TEXTO_PASSA_EQUIPE,
    });
  }
  if (!busca.opcoes.length) {
    return passarParaHumano(estado, phone, {
      motivo: 'sem_horario', rotulo: '📭 Lead pronta para agendar, mas a agenda da Elena não tem horário livre',
      detalhe: 'A agenda dela está toda ocupada ou bloqueada nos próximos dias. Libere um horário e marque com ela.',
      textoLead: T.TEXTO_SEM_HORARIO,
    });
  }
  const p = estado.preferencias || {};
  estado.etapa = 'oferta';
  estado.opcoes = busca.opcoes;
  estado.oferecidos = [...busca.opcoes];
  estado.rodadas = 1;
  estado.indefinidas = 0;
  await dep.salvarEstado(phone, estado);
  await falar(estado, phone, T.textoOferta({
    nome: estado.nome, opcoes: busca.opcoes, casouPreferencia: busca.casou,
    temPreferencia: !!((p.dias || []).length || (p.turnos || []).length), jaApresentou,
    tipoAbertura: estado.tipoAbertura || 'padrao',
  }));
  await dep.salvarEstado(phone, estado);
  registrar(estado, phone, 'ofertou', {
    opcoes: busca.opcoes, casou: busca.casou, temPreferencia: !!((p.dias || []).length || (p.turnos || []).length),
  });
  console.log(`📅 [agendamento] ${phone}: ${busca.opcoes.length} horário(s) oferecido(s) (${estado.canal})`);
  return { ok: true, ofertou: true };
}

/** Resposta à pergunta de dia e turno. */
async function naPreferencia(estado, phone, mensagem) {
  const lido = preferenciasDoTexto(mensagem, dep.agora());
  const p = estado.preferencias || { dias: [], turnos: [] };
  p.dias = [...new Set([...(p.dias || []), ...lido.dias])];
  p.turnos = [...new Set([...(p.turnos || []), ...lido.turnos])];
  estado.preferencias = p;
  if (lido.dias.length || lido.turnos.length || lido.qualquer) {
    registrar(estado, phone, 'preferencia_respondida', { dias: lido.dias, turnos: lido.turnos, qualquer: !!lido.qualquer });
  }
  if (lido.dias.length || lido.turnos.length || lido.qualquer || estado.indefinidas >= 1) {
    return ofertar(estado, phone, { jaApresentou: true });
  }
  if (/\?/.test(mensagem)) {
    return passarParaHumano(estado, phone, {
      motivo: 'pergunta', rotulo: '❓ A lead fez uma pergunta antes de escolher o dia', textoDaLead: mensagem,
      textoLead: T.TEXTO_PASSA_EQUIPE,
    });
  }
  estado.indefinidas = (estado.indefinidas || 0) + 1;
  await falar(estado, phone, T.TEXTO_PEDE_PREFERENCIA_DE_NOVO);
  await dep.salvarEstado(phone, estado);
  return { ok: true, pediuPreferencia: true };
}

// ─── Condução ───────────────────────────────────────────────────────────────

/** Trata a resposta da lead. Devolve {tratado:false} se não há agendamento. */
export async function conduzirAgendamento({ phone, mensagem }) {
  const estado = await dep.lerEstado(phone);
  if (!estado) return { tratado: false };
  await dep.historico(phone, 'user', mensagem);

  try {
    let r;
    if (estado.etapa === 'preferencia') r = await naPreferencia(estado, phone, mensagem);
    else if (estado.etapa === 'oferta' || estado.etapa === 'remarcacao') r = await naOferta(estado, phone, mensagem);
    else if (estado.etapa === 'confirmacao') r = await naConfirmacao(estado, phone, mensagem);
    else r = await jaAgendado(estado, phone, mensagem);
    return { tratado: true, ...r };
  } catch (err) {
    console.error(`❌ [agendamento] erro conduzindo ${phone}: ${err.message}`);
    await passarParaHumano(estado, phone, {
      tipo: 'tecnico', motivo: 'tecnico', rotulo: '🔧 Falha técnica no agendamento direto — assuma a conversa',
      detalhe: `Erro: ${err.message}\nEtapa: ${estado.etapa}`, textoDaLead: mensagem, textoLead: T.TEXTO_FALHA,
    });
    return { tratado: true, humano: true };
  }
}

async function naOferta(estado, phone, mensagem) {
  const total = estado.opcoes.length;
  let escolha = opcaoEscolhida(mensagem, total);
  if (!escolha && total === 1 && aceitouHorario(mensagem)) escolha = 1;
  let acao = escolha ? 'escolheu' : null;
  let pode = { dias: [], turnos: [] };
  if (!acao) {
    const c = await dep.classificar({
      etapa: estado.etapa, mensagem, opcoes: estado.opcoes, inicio: estado.inicio || null,
      ultimaDoAgente: estado.ultimaDoAgente || '',
    });
    acao = c.acao; escolha = c.opcao;
    pode = { dias: c.dias || [], turnos: c.turnos || [] };
  }

  if (acao === 'escolheu') return marcar(estado, phone, estado.opcoes[escolha - 1], mensagem);

  if (acao === 'outros_horarios') {
    if (estado.rodadas >= MAX_RODADAS) {
      return passarParaHumano(estado, phone, {
        motivo: 'nenhum_serviu', rotulo: '🗓️ Nenhum horário da Elena serviu para a lead',
        detalhe: `Ela recusou ${estado.oferecidos.length} horários oferecidos.`, textoDaLead: mensagem,
      });
    }
    // Ela disse quando pode ("só quinta de manhã"): a próxima busca usa isso.
    if (!pode.dias.length && !pode.turnos.length && !/\bn[aã]o\b/i.test(mensagem)) {
      const lido = preferenciasDoTexto(mensagem, dep.agora());
      pode = { dias: lido.dias, turnos: lido.turnos };
    }
    if (pode.dias.length || pode.turnos.length) {
      const atual = estado.preferencias || {};
      estado.preferencias = {
        dias: pode.dias.length ? pode.dias : (pode.turnos.length ? [] : atual.dias || []),
        turnos: pode.turnos.length ? pode.turnos : (atual.turnos || []),
      };
    }
    const { opcoes } = await buscarOpcoes(estado, { excluir: estado.oferecidos });
    if (!opcoes.length) {
      return passarParaHumano(estado, phone, {
        motivo: 'sem_horario', rotulo: '🗓️ Nenhum horário da Elena serviu e a agenda não tem outros',
        detalhe: 'A agenda dela não tem outro horário livre nos próximos dias. Libere um horário e marque com ela.',
        textoDaLead: mensagem, textoLead: T.TEXTO_SEM_HORARIO,
      });
    }
    estado.opcoes = opcoes;
    estado.oferecidos.push(...opcoes);
    estado.rodadas += 1;
    estado.indefinidas = 0;
    registrar(estado, phone, 'reofertou', { motivo: 'outros', rodada: estado.rodadas, opcoes, preferencias: estado.preferencias });
    const novoPeriodo = pode.dias.length || pode.turnos.length;
    await falar(estado, phone, novoPeriodo
      ? T.textoOferta({ nome: estado.nome, opcoes, casouPreferencia: estado.ultimaBuscaCasou !== false, temPreferencia: true, jaApresentou: true })
      : T.textoOutrasOpcoes({ opcoes, motivo: 'outros' }));
    await dep.salvarEstado(phone, estado);
    return { ok: true, reofertou: true };
  }

  if (acao === 'desistiu') {
    return passarParaHumano(estado, phone, {
      motivo: 'desistiu', rotulo: estado.etapa === 'remarcacao' ? '↩️ Pediu para remarcar e depois desistiu' : '↩️ Estava agendando e desistiu',
      textoDaLead: mensagem, textoLead: 'Tudo bem! Se mudar de ideia, é só me chamar por aqui 🌿',
    });
  }

  if (acao === 'outro' && estado.indefinidas + 1 < MAX_INDEFINIDAS) {
    estado.indefinidas += 1;
    await falar(estado, phone, T.textoPedeNumero({ opcoes: estado.opcoes }));
    await dep.salvarEstado(phone, estado);
    return { ok: true, pediuNumero: true };
  }

  return passarParaHumano(estado, phone, {
    motivo: acao === 'pergunta' ? 'pergunta' : 'nao_entendeu', rotulo: acao === 'pergunta' ? '❓ Fez uma pergunta no meio do agendamento' : '❓ Resposta que o agente não entendeu no agendamento',
    detalhe: `Horários oferecidos:\n${estado.opcoes.map((o, i) => `${i + 1}. ${new Date(o).toISOString()}`).join('\n')}`,
    textoDaLead: mensagem,
  });
}

async function marcar(estado, phone, inicio, mensagem) {
  const remarcacao = estado.etapa === 'remarcacao';
  const r = remarcacao
    ? await dep.hub.remarcar({ cardId: estado.cardId, phone, inicio })
    : await dep.hub.reservar({
      phone, nome: estado.nome, inicio, canal: estado.canal,
      source: estado.dadosLead?.source || null, origin: estado.dadosLead?.origin || null,
      email: estado.dadosLead?.email || null,
    });

  if (r?.ok) {
    estado.etapa = 'agendado';
    estado.cardId = r.card_id;
    estado.inicio = new Date(r.appointment_date || inicio).toISOString();
    estado.meetLink = r.meet_link || null;
    estado.opcoes = [];
    estado.indefinidas = 0;
    await dep.salvarEstado(phone, estado);
    await falar(estado, phone, remarcacao
      ? T.textoRemarcado({ nome: estado.nome, inicio: estado.inicio, meetLink: estado.meetLink })
      : T.textoAgendado({ nome: estado.nome, inicio: estado.inicio, meetLink: estado.meetLink }));
    await dep.salvarEstado(phone, estado);
    registrar(estado, phone, remarcacao ? 'remarcou' : 'agendou', {
      inicio: estado.inicio, rodada: estado.rodadas, casou: estado.ultimaBuscaCasou !== false,
      preferencias: estado.preferencias || {},
    });
    await informarKarina(T.avisoAgendou({ nome: estado.nome, phone, inicio: estado.inicio, remarcacao }));
    console.log(`✅ [agendamento] ${phone} ${remarcacao ? 'remarcada' : 'agendada'}: card ${r.card_id} em ${estado.inicio}`);
    return { ok: true, agendou: true, cardId: r.card_id };
  }

  if (r?.motivo === 'horario_indisponivel') {
    const { opcoes } = await buscarOpcoes(estado, { excluir: [inicio] });
    if (!opcoes.length) {
      return passarParaHumano(estado, phone, {
        motivo: 'sem_horario', rotulo: '🗓️ O horário escolhido foi tomado e não sobrou outro na agenda da Elena',
        textoDaLead: mensagem, textoLead: T.TEXTO_SEM_HORARIO,
      });
    }
    estado.opcoes = opcoes;
    estado.oferecidos.push(...opcoes.filter(o => !estado.oferecidos.includes(o)));
    registrar(estado, phone, 'reofertou', { motivo: 'tomado', opcoes });
    await falar(estado, phone, T.textoOutrasOpcoes({ opcoes, motivo: 'tomado' }));
    await dep.salvarEstado(phone, estado);
    return { ok: true, reofertou: true };
  }

  if (r?.motivo === 'ja_agendada' && r.appointment_date) {
    estado.etapa = 'agendado';
    estado.cardId = r.card_id;
    estado.inicio = new Date(r.appointment_date).toISOString();
    registrar(estado, phone, 'ja_agendada', { inicio: estado.inicio });
    await falar(estado, phone, T.textoJaAgendada({ inicio: estado.inicio }));
    await dep.salvarEstado(phone, estado);
    return { ok: true, jaAgendada: true };
  }

  return passarParaHumano(estado, phone, {
    tipo: 'tecnico', motivo: 'tecnico', rotulo: '🔧 O Hub recusou o agendamento — marque você',
    detalhe: `Horário escolhido: ${inicio}\nResposta do Hub: ${JSON.stringify(r || {}).slice(0, 300)}`,
    textoDaLead: mensagem, textoLead: T.TEXTO_FALHA,
  });
}

async function iniciarRemarcacao(estado, phone, mensagem) {
  await dep.hub.resposta({ cardId: estado.cardId, phone, resposta: 'remarcar' }).catch(err =>
    console.error(`[agendamento] card não foi para Reagendar (${phone}): ${err.message}`));
  estado.etapa = 'remarcacao';
  estado.oferecidos = [];
  estado.rodadas = 0;
  estado.indefinidas = 0;
  const { opcoes } = await buscarOpcoes(estado, { excluir: estado.inicio ? [estado.inicio] : [] });
  if (!opcoes.length) {
    return passarParaHumano(estado, phone, {
      motivo: 'sem_horario', rotulo: '🗓️ Quer remarcar, mas a agenda da Elena não tem outro horário',
      detalhe: 'O card está em "Reagendar". Abra horários "Disponível" e remarque com ela.',
      textoDaLead: mensagem, textoLead: T.TEXTO_SEM_HORARIO,
    });
  }
  estado.opcoes = opcoes;
  estado.oferecidos = [...opcoes];
  estado.rodadas = 1;
  registrar(estado, phone, 'quer_remarcar', { de: estado.inicio || null, opcoes });
  await falar(estado, phone, T.textoOutrasOpcoes({ opcoes, motivo: 'remarcar' }));
  await dep.salvarEstado(phone, estado);
  return { ok: true, remarcando: true };
}

async function cancelar(estado, phone, mensagem) {
  const r = await dep.hub.resposta({ cardId: estado.cardId, phone, resposta: 'cancelou' });
  if (!r?.ok) throw new Error(`cancelamento recusado: ${r?.motivo || 'sem resposta'}`);
  registrar(estado, phone, 'cancelou', { inicio: estado.inicio || null, etapa: estado.etapa });
  await falar(estado, phone, T.textoCancelou({ nome: estado.nome }));
  await dep.apagarEstado(phone);
  await informarKarina(`❌ ${estado.nome || phone} cancelou a pré-consulta de ${new Date(estado.inicio).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })} com a Elena (card em Cancelada).\n💬 "${String(mensagem).slice(0, 200)}"\n🔗 https://wa.me/${phone}`);
  console.log(`❌ [agendamento] ${phone} cancelou (card ${estado.cardId})`);
  return { ok: true, cancelou: true };
}

async function naConfirmacao(estado, phone, mensagem) {
  let acao = confirmacaoInequivoca(mensagem) ? 'confirmou' : null;
  if (!acao) {
    acao = (await dep.classificar({
      etapa: 'confirmacao', mensagem, inicio: estado.inicio, ultimaDoAgente: estado.ultimaDoAgente || '',
    })).acao;
  }
  if (acao === 'confirmou') {
    const r = await dep.hub.resposta({ cardId: estado.cardId, phone, resposta: 'confirmou' });
    if (!r?.ok) throw new Error(`confirmação recusada: ${r?.motivo || 'sem resposta'}`);
    estado.etapa = 'agendado';
    registrar(estado, phone, 'confirmou', { inicio: estado.inicio });
    await falar(estado, phone, T.textoConfirmou({ inicio: estado.inicio, nutri: estado.nutri || 'Elena' }));
    await dep.salvarEstado(phone, estado);
    console.log(`👍 [agendamento] ${phone} confirmou (card ${estado.cardId})`);
    return { ok: true, confirmou: true };
  }
  if (acao === 'remarcar') return iniciarRemarcacao(estado, phone, mensagem);
  if (acao === 'cancelou') return cancelar(estado, phone, mensagem);
  return passarParaHumano(estado, phone, {
    motivo: 'nao_entendeu', rotulo: '❓ Respondeu a confirmação da véspera com algo que o agente não trata',
    detalhe: `Pré-consulta: ${estado.inicio}`, textoDaLead: mensagem,
  });
}

async function jaAgendado(estado, phone, mensagem) {
  const { acao } = await dep.classificar({
    etapa: 'agendado', mensagem, inicio: estado.inicio, ultimaDoAgente: estado.ultimaDoAgente || '',
  });
  if (acao === 'agradecimento') return { ok: true, silencio: true };
  if (acao === 'remarcar') return iniciarRemarcacao(estado, phone, mensagem);
  if (acao === 'cancelou') return cancelar(estado, phone, mensagem);
  return passarParaHumano(estado, phone, {
    motivo: 'nao_entendeu', rotulo: '❓ Mensagem depois de agendada que o agente não trata',
    detalhe: estado.inicio ? `Pré-consulta: ${estado.inicio}` : null, textoDaLead: mensagem,
  });
}

// ─── Confirmação da véspera ─────────────────────────────────────────────────

function horaBrt(agora) {
  return new Date(new Date(agora).getTime() + BRT_OFFSET_MS).getUTCHours();
}

/**
 * Uma varredura: pede ao Hub as pré-consultas de amanhã que ainda não
 * receberam a confirmação, trava cada uma no Hub (só sai uma vez) e manda.
 * Só na janela segura (9h–20h) e a partir de AGENDAMENTO_CONFIRMACAO_HORA
 * (padrão 10h). Sem jornada ainda, espera até as 16h por ela.
 */
export async function varrerConfirmacoes() {
  const env = dep.env();
  if (!confirmacaoLigada(env)) return { rodou: false, motivo: 'desligada' };
  const agora = dep.agora();
  const hora = horaBrt(agora);
  const aPartirDe = Number(env.AGENDAMENTO_CONFIRMACAO_HORA || 10);
  if (!dentroDaJanelaSegura(agora) || hora < aPartirDe) return { rodou: false, motivo: 'fora_do_horario' };

  const { confirmacoes = [] } = await dep.hub.confirmacoes({});
  const enviadas = [];
  for (const c of confirmacoes) {
    if (!c.jornada_url && hora < 16) continue;
    const phone = normalizePhone(String(c.phone || ''));
    if (!phone) continue;
    const atual = await dep.lerEstado(phone);
    // Já está no meio de outra coisa conosco (escolhendo horário, por exemplo): não atropela.
    if (atual && atual.etapa !== 'agendado') continue;
    const trava = await dep.hub.confirmacaoEnviando({ cardId: c.card_id, appointmentDate: c.appointment_date });
    if (!trava?.liberado) continue;

    const inicio = new Date(c.appointment_date).toISOString();
    const estado = {
      etapa: 'confirmacao', canal: c.canal === 'inbound' ? 'inbound' : 'sdr', nome: c.nome, nutri: c.nutri || 'Elena',
      cardId: c.card_id, inicio, meetLink: c.meet_link || null, opcoes: [], oferecidos: [], rodadas: 0, indefinidas: 0,
      preferencias: {}, dadosLead: {}, confirmacaoEm: agora.toISOString(),
    };
    try {
      await dep.salvarEstado(phone, estado);
      await falar(estado, phone, T.textoConfirmacaoVespera({
        nome: c.nome, inicio, jornadaUrl: c.jornada_url, meetLink: c.meet_link, nutri: c.nutri || 'Elena', agora,
      }), { skipDelay: true });
      await dep.salvarEstado(phone, estado);
      enviadas.push(c.card_id);
      registrar(estado, phone, 'confirmacao_enviada', { inicio, comJornada: !!c.jornada_url });
      console.log(`📨 [agendamento] confirmação da véspera enviada a ${phone} (card ${c.card_id})`);
    } catch (err) {
      console.error(`❌ [agendamento] confirmação não saiu para ${phone}: ${err.message}`);
      await dep.apagarEstado(phone);
      await avisarHumano(estado, phone, {
        tipo: 'tecnico', rotulo: '🔧 A confirmação da véspera NÃO saiu — confirme na mão',
        detalhe: `Pré-consulta: ${inicio}\nErro: ${err.message}`,
      }).catch(() => {});
    }
  }
  return { rodou: true, total: confirmacoes.length, enviadas };
}

export function iniciarJobConfirmacoes(intervaloMs = 10 * 60 * 1000) {
  const rodar = () => varrerConfirmacoes()
    .then(r => { if (r.rodou && r.enviadas.length) console.log(`[agendamento] varredura: ${r.enviadas.length}/${r.total} confirmações`); })
    .catch(err => console.error(`[agendamento] varredura de confirmações falhou: ${err.message}`));
  // A primeira só depois de um minuto: o Redis sobe com lazyConnect.
  setTimeout(rodar, 60 * 1000);
  return setInterval(rodar, intervaloMs);
}
