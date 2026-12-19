// Leitura da resposta da lead no agendamento direto. O modelo SÓ classifica:
// nenhum texto dele vai para a lead (os textos são fixos e aprovados, em
// textos.js). Falhou ou veio fora do formato → 'outro', e 'outro' acaba numa
// pessoa, nunca num agendamento.

import Anthropic from '@anthropic-ai/sdk';
import { config } from '../../config/index.js';
import { rotuloOpcao, rotuloLongo, normalizarClassificacao } from './regras.js';

let client = null;
function cliente() {
  if (!client) client = new Anthropic({ apiKey: config.anthropic.apiKey });
  return client;
}

const SISTEMA = `Você lê a resposta de uma pessoa no WhatsApp durante o agendamento de uma pré-consulta de nutrição e devolve SÓ um JSON, sem texto em volta.

Formato: {"acao": "<uma das ações permitidas>", "opcao": <número da opção ou null>, "dias": [], "turnos": []}

Regras:
- "escolheu": ela escolheu claramente UMA das opções listadas (pelo número, pelo dia ou pelo horário). Preencha "opcao" com o número da lista. Se ela citar um dia/horário que NÃO está na lista, não é "escolheu".
- Se só houver UMA opção e ela aceitar ("sim", "pode ser", "fechado", "ótimo"), é "escolheu" com "opcao": 1.
- "outros_horarios": nenhuma opção serve, ou ela pede outro dia/horário, ou diz quando pode (ex.: "só consigo à noite"). Nesse caso preencha "dias" (seg, ter, qua, qui, sex, sab, dom) e "turnos" (manha, tarde, noite) SÓ com o que ela diz que PODE; o que ela recusa não entra. Sem indicação, listas vazias.
- "desistiu": não quer mais marcar.
- "confirmou": confirma que vai participar.
- "remarcar": quer mudar o dia ou o horário, ou diz que não vai poder naquele horário mas quer outro.
- "cancelou": não vai e não quer remarcar.
- "agradecimento": só agradece, manda emoji, "ok", "obrigada", sem pedir nada.
- "pergunta": faz uma pergunta (preço, como funciona, duração, online/presencial, qualquer dúvida).
- "outro": qualquer outra coisa, ou se você não tiver certeza.
Na dúvida entre duas ações, use "outro".`;

const DESCRICAO_ETAPA = {
  oferta: 'O agente ofereceu horários e espera que ela escolha um.',
  remarcacao: 'Ela pediu para remarcar; o agente ofereceu novos horários e espera que ela escolha um.',
  confirmacao: 'Na véspera, o agente pediu para ela confirmar a pré-consulta marcada.',
  agendado: 'A pré-consulta já está marcada. Ela mandou uma mensagem nova.',
};

const ACOES_ETAPA = {
  oferta: 'escolheu, outros_horarios, desistiu, pergunta, outro',
  remarcacao: 'escolheu, outros_horarios, desistiu, pergunta, outro',
  confirmacao: 'confirmou, remarcar, cancelou, pergunta, outro',
  agendado: 'agradecimento, remarcar, cancelou, pergunta, outro',
};

export function montarPedido({ etapa, mensagem, opcoes = [], inicio = null, ultimaDoAgente = '' }) {
  return [
    `Situação: ${DESCRICAO_ETAPA[etapa] || DESCRICAO_ETAPA.oferta}`,
    inicio ? `Pré-consulta marcada: ${rotuloLongo(inicio)}` : null,
    opcoes.length ? `Opções oferecidas:\n${opcoes.map((o, i) => `${i + 1}. ${rotuloOpcao(o)}`).join('\n')}` : null,
    ultimaDoAgente ? `Última mensagem do agente:\n"""${String(ultimaDoAgente).slice(0, 800)}"""` : null,
    `Ações permitidas: ${ACOES_ETAPA[etapa] || ACOES_ETAPA.oferta}`,
    `Resposta dela:\n"""${String(mensagem).slice(0, 1000)}"""`,
  ].filter(Boolean).join('\n\n');
}

export async function classificarResposta({ etapa, mensagem, opcoes = [], inicio = null, ultimaDoAgente = '' }) {
  try {
    const r = await cliente().messages.create({
      model: config.anthropic.model,
      max_tokens: 100,
      system: SISTEMA,
      messages: [{ role: 'user', content: montarPedido({ etapa, mensagem, opcoes, inicio, ultimaDoAgente }) }],
    });
    const bruto = (r.content?.[0]?.text || '').replace(/```json|```/g, '').trim();
    const json = JSON.parse(bruto.match(/\{[\s\S]*\}/)?.[0] || bruto);
    return normalizarClassificacao(etapa, json, opcoes.length);
  } catch (err) {
    console.error(`[agendamento] classificação falhou: ${err.message}`);
    return { acao: 'outro', opcao: null };
  }
}
