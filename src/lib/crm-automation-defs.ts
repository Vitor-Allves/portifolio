// Automações do CRM (especificação v1.0, módulo 9): the ten rules the spec
// lists, each with its trigger, condition, action and the parameters an
// Administrador may adjust (prazo, responsável, tipo de tarefa...). Pure —
// shared by the server and the screens. Automations never send messages:
// they create tasks, reminders, history lines and notices in the bell.

export const AUTOMATION_STATUSES = [
  { id: "ativa", label: "Ativa" },
  { id: "pausada", label: "Pausada" },
  { id: "desativada", label: "Desativada" },
] as const;
export type AutomationStatus = (typeof AUTOMATION_STATUSES)[number]["id"];
export function isAutomationStatus(v: unknown): v is AutomationStatus {
  return AUTOMATION_STATUSES.some((s) => s.id === v);
}

export type AutomationId =
  | "novo_lead"
  | "lead_atribuido"
  | "lead_sem_movimentacao"
  | "reuniao_agendada"
  | "proposta_enviada"
  | "lead_sem_resposta"
  | "cliente_onboarding"
  | "renovacao_contrato"
  | "cliente_sem_atualizacao"
  | "resposta_campanha"
  | "proposta_vencendo"
  | "retorno_agendado"
  | "diagnostico_realizado"
  | "oportunidade_sem_responsavel"
  | "transferencia_solicitada"
  | "proposta_aprovada"
  | "lead_cliente"
  | "resposta_whatsapp";

/** Every adjustable parameter; each automation uses some of them (`fields`). */
export type AutomationConfig = {
  /** crm_options id (task_kind). */
  taskKind?: string;
  title?: string;
  /** Task due this many days after the trigger (0 = same day). */
  dueDays?: number;
  /** crm_options id (priority). */
  priority?: string;
  /** Who gets the task / notice: "lead" = the lead's (or opportunity's) owner, or a user id. */
  owner?: string;
  /** When the lead has no owner: a user id, or null = nobody (task without owner / no notice). */
  fallbackOwnerId?: string | null;
  /** Days without movement / without an answer / before a contract ends (scheduled checks). */
  days?: number;
  /** From this day of the month on, a client without the month's acompanhamento gets a task (1–28). */
  dayOfMonth?: number;
  /** Meeting reminder, minutes before (all-day meetings: 08:00 that day). */
  reminderMinutes?: number;
  /** Temperature to set on a campaign reply ("" = leave as is). */
  temperature?: string;
  notifyOwner?: boolean;
  /** Also tell the Gestores and Administradores. */
  notifyManagers?: boolean;
  /** Also create the task (rules whose main action is a notice). */
  createTask?: boolean;
  /** Only leads from these origins ([] = all). */
  sources?: string[];
  /** Lead novo de cliente: the WhatsApp number that also gets the notices ("" = none). */
  whatsappTo?: string;
  /** …and the approved template that reopens the 24h window: "name|language|placeholders" ("" = none). */
  whatsappTemplate?: string;
  /**
   * …and the approved template with one {{1}} that carries the notice itself when the window is
   * closed — so it arrives without an answer (asked by Vitor, dez/2026): "name|language|1" ("" = none).
   */
  whatsappAlertTemplate?: string;
  /** Lead novo de cliente: the day's summary per client, at 06:00 of the next day. */
  dailySummary?: boolean;
};

export type AutomationField = keyof AutomationConfig;

export type AutomationDef = {
  id: AutomationId;
  /** The spec's number (1–10). */
  number: number;
  name: string;
  trigger: string;
  condition: string;
  action: string;
  /** Runs on the daily check instead of on an event. */
  scheduled: boolean;
  /** false = not ready to be turned on yet. */
  available: boolean;
  fields: AutomationField[];
  defaults: AutomationConfig;
};

export const AUTOMATION_DEFS: AutomationDef[] = [
  {
    id: "novo_lead",
    number: 1,
    name: "Novo lead: tarefa de primeiro contato",
    trigger: "Um lead novo entra no CRM (cadastro manual ou primeira mensagem no WhatsApp).",
    condition: "Origem: todas ou só as escolhidas. Importações de planilha ficam de fora.",
    action: "Cria a tarefa de primeiro contato na oportunidade aberta do lead.",
    scheduled: false,
    available: true,
    fields: ["taskKind", "title", "dueDays", "priority", "owner", "fallbackOwnerId", "sources"],
    defaults: { taskKind: "primeiro_contato", title: "Primeiro contato", dueDays: 0, priority: "alta", owner: "lead", fallbackOwnerId: null, sources: [] },
  },
  {
    id: "lead_atribuido",
    number: 2,
    name: "Lead atribuído: avisar o responsável",
    trigger: "O responsável de um lead muda (no cadastro, no contato, em lote ou na transferência de carteira).",
    condition: "Não avisa quem atribuiu o lead a si mesmo. Em lote, um só aviso por pessoa.",
    action: "Aviso no sino do novo responsável.",
    scheduled: false,
    available: true,
    fields: [],
    defaults: {},
  },
  {
    id: "lead_sem_movimentacao",
    number: 3,
    name: "Lead sem movimentação: alerta",
    trigger: "Verificação diária.",
    condition: "Oportunidade aberta parada na mesma etapa há X dias, sem mensagem nem tarefa concluída nesse período.",
    action: "Alerta no sino do responsável, uma vez para cada parada.",
    scheduled: true,
    available: true,
    fields: ["days", "owner", "fallbackOwnerId"],
    defaults: { days: 7, owner: "lead", fallbackOwnerId: null },
  },
  {
    id: "reuniao_agendada",
    number: 4,
    name: "Reunião agendada: lembrete",
    trigger: "Uma tarefa de reunião é criada com data.",
    condition: "Só quando quem criou não escolheu um lembrete.",
    action: "Põe o lembrete no sino do responsável (reunião de dia todo: no dia, às 8h).",
    scheduled: false,
    available: true,
    fields: ["taskKind", "reminderMinutes"],
    defaults: { taskKind: "reuniao", reminderMinutes: 60 },
  },
  {
    id: "proposta_enviada",
    number: 5,
    name: "Proposta enviada: follow-up",
    trigger: "Uma oportunidade entra em Proposta enviada.",
    condition: "A oportunidade ainda não tem uma tarefa pendente desse tipo.",
    action: "Cria a tarefa de follow-up para daqui a X dias.",
    scheduled: false,
    available: true,
    fields: ["taskKind", "title", "dueDays", "priority", "owner", "fallbackOwnerId"],
    defaults: { taskKind: "follow_up", title: "Follow-up da proposta", dueDays: 3, priority: "media", owner: "lead", fallbackOwnerId: null },
  },
  {
    id: "lead_sem_resposta",
    number: 6,
    name: "Lead sem resposta: tarefa de acompanhamento",
    trigger: "Verificação diária.",
    condition:
      "A última mensagem da conversa foi nossa (não de campanha), há X dias ou mais, sem resposta; o lead tem oportunidade aberta e nenhuma tarefa pendente.",
    action: "Cria a tarefa de acompanhamento para hoje.",
    scheduled: true,
    available: true,
    fields: ["days", "taskKind", "title", "priority", "owner", "fallbackOwnerId"],
    defaults: { days: 3, taskKind: "follow_up", title: "Retomar contato (sem resposta)", priority: "media", owner: "lead", fallbackOwnerId: null },
  },
  {
    id: "cliente_onboarding",
    number: 7,
    name: "Lead convertido em cliente: onboarding",
    trigger: "Uma oportunidade é ganha.",
    condition: "O contato tem empresa. Se a empresa já é cliente, a oportunidade vira um contrato novo dela (sem onboarding).",
    action: "Cadastra o cliente em Onboarding (serviço e valor negociado como contrato) e cria a tarefa de onboarding para o responsável.",
    scheduled: false,
    available: true,
    fields: ["taskKind", "title", "dueDays", "priority", "fallbackOwnerId"],
    defaults: { taskKind: "acompanhamento_cliente", title: "Onboarding do cliente", dueDays: 2, priority: "alta", fallbackOwnerId: null },
  },
  {
    id: "renovacao_contrato",
    number: 8,
    name: "Contrato perto da renovação: alerta",
    trigger: "Verificação diária.",
    condition: "Contrato vigente de um cliente que termina nos próximos X dias.",
    action: "Aviso no sino do responsável pelo cliente, uma vez para cada data de fim.",
    scheduled: true,
    available: true,
    fields: ["days", "fallbackOwnerId"],
    defaults: { days: 30, fallbackOwnerId: null },
  },
  {
    id: "cliente_sem_atualizacao",
    number: 9,
    name: "Cliente sem atualização mensal: tarefa",
    trigger: "Verificação diária, a partir do dia X do mês.",
    condition: "Cliente em Onboarding ou Ativo sem o acompanhamento do mês registrado.",
    action: "Cria a tarefa de atualização para o responsável pelo cliente, uma por mês.",
    scheduled: true,
    available: true,
    fields: ["dayOfMonth", "taskKind", "title", "priority", "fallbackOwnerId"],
    defaults: { dayOfMonth: 25, taskKind: "acompanhamento_cliente", title: "Atualizar o acompanhamento do mês", priority: "media", fallbackOwnerId: null },
  },
  {
    id: "resposta_campanha",
    number: 10,
    name: "Resposta de campanha: registrar e sinalizar interesse",
    trigger: "O contato responde no WhatsApp até 3 dias depois de receber uma campanha.",
    condition: "Só a primeira resposta a cada campanha.",
    action: "Registra no histórico do contato, marca a temperatura e avisa o responsável.",
    scheduled: false,
    available: true,
    fields: ["temperature", "notifyOwner"],
    defaults: { temperature: "quente", notifyOwner: true },
  },
  // Evolução v1.0 (item 7).
  {
    id: "proposta_vencendo",
    number: 11,
    name: "Proposta perto do vencimento: aviso",
    trigger: "Verificação diária.",
    condition: "Proposta enviada (ou visualizada, em negociação) que vence nos próximos X dias.",
    action: "Aviso no sino do responsável, uma vez para cada data de validade.",
    scheduled: true,
    available: true,
    fields: ["days", "fallbackOwnerId"],
    defaults: { days: 3, fallbackOwnerId: null },
  },
  {
    id: "retorno_agendado",
    number: 12,
    name: "Retorno agendado: tarefa",
    trigger: "Verificação diária.",
    condition: "Contato com data de retorno chegando (X dias antes; 1 = no dia) e sem tarefa pendente.",
    action: "Cria a tarefa de retorno para a data combinada, uma vez para cada data.",
    scheduled: true,
    available: true,
    fields: ["days", "taskKind", "title", "priority", "owner", "fallbackOwnerId"],
    defaults: { days: 1, taskKind: "retorno_comercial", title: "Retornar o contato (data combinada)", priority: "media", owner: "lead", fallbackOwnerId: null },
  },
  {
    id: "diagnostico_realizado",
    number: 13,
    name: "Diagnóstico realizado: tarefa",
    trigger: "Um diagnóstico comercial é salvo (cada versão).",
    condition: "O lead não tem uma tarefa pendente desse tipo.",
    action: "Cria a tarefa do próximo passo (por exemplo, preparar a proposta) para daqui a X dias.",
    scheduled: false,
    available: true,
    fields: ["taskKind", "title", "dueDays", "priority", "owner", "fallbackOwnerId"],
    defaults: { taskKind: "preparacao_proposta", title: "Preparar a proposta", dueDays: 2, priority: "media", owner: "lead", fallbackOwnerId: null },
  },
  {
    id: "oportunidade_sem_responsavel",
    number: 14,
    name: "Oportunidade sem responsável: alerta",
    trigger: "Verificação diária.",
    condition: "Oportunidade aberta, sem responsável (nem no lead), criada há X dias ou mais.",
    action: "Aviso no sino de quem foi escolhido (sem escolha: Gestores e Administradores), uma vez por oportunidade.",
    scheduled: true,
    available: true,
    fields: ["days", "fallbackOwnerId"],
    defaults: { days: 1, fallbackOwnerId: null },
  },
  {
    id: "transferencia_solicitada",
    number: 15,
    name: "Transferência solicitada: aviso",
    trigger: "Alguém pede a transferência de um lead.",
    condition: "Não avisa quem pediu.",
    action: "Aviso no sino de quem aprova (Gestores e Administradores) e, se marcado, do responsável atual do lead.",
    scheduled: false,
    available: true,
    fields: ["notifyOwner"],
    defaults: { notifyOwner: true },
  },
  {
    id: "proposta_aprovada",
    number: 16,
    name: "Proposta aprovada: aviso e formalização",
    trigger: "O cliente aprova a proposta pelo link (ou a equipe registra a aprovação).",
    condition: "Uma vez por proposta.",
    action: "Aviso no sino do responsável (e, se marcado, dos Gestores) e, se marcado, tarefa para formalizar o contrato.",
    scheduled: false,
    available: true,
    fields: ["notifyManagers", "createTask", "taskKind", "title", "dueDays", "priority", "fallbackOwnerId"],
    defaults: {
      notifyManagers: true,
      createTask: false,
      taskKind: "tarefa",
      title: "Formalizar o contrato da proposta aprovada",
      dueDays: 1,
      priority: "alta",
      fallbackOwnerId: null,
    },
  },
  {
    id: "lead_cliente",
    number: 17,
    name: "Lead novo de cliente (Meta e Google): aviso",
    trigger: "Chega um lead nas campanhas de um cliente: conversa iniciada ou cadastro na Meta, conversão no Google.",
    condition: "Conferido a cada 5 minutos pelo servidor, com o CRM aberto ou não (o Google, a cada 15). Não diz quem é o lead, só de qual cliente. Às 6h, o resumo do dia anterior por cliente.",
    action:
      "Aviso “Chegou lead — cliente” no sino, em pop-up e no navegador, para quem vê aquele cliente no Intelligence — e, se configurado, no WhatsApp escolhido (janela de 24h fechada: manda antes o modelo aprovado e os avisos seguem quando a pessoa responder).",
    scheduled: false,
    available: true,
    fields: ["notifyManagers", "notifyOwner", "dailySummary", "whatsappTo", "whatsappAlertTemplate", "whatsappTemplate"],
    defaults: { notifyManagers: true, notifyOwner: true, dailySummary: true, whatsappTo: "", whatsappAlertTemplate: "", whatsappTemplate: "" },
  },
  {
    id: "resposta_whatsapp",
    number: 18,
    name: "Contato respondeu: aviso no WhatsApp",
    trigger: "Um contato escreve no WhatsApp do CRM depois da última mensagem da equipe (ou pela primeira vez).",
    condition: "Um aviso por resposta: as mensagens seguidas do mesmo contato não repetem o aviso. “SAIR” e “Não quero” não avisam.",
    action:
      "Mensagem no WhatsApp de avisos (o mesmo da automação 17, com a mesma regra da janela de 24h) com o nome, o telefone e o começo do que o contato escreveu.",
    scheduled: false,
    available: true,
    fields: [],
    defaults: {},
  },
];

/**
 * Rules that start on: as they come (createTask off), they only give the
 * notices the CRM already gave before them.
 */
export const AUTOMATIONS_ON_BY_DEFAULT: AutomationId[] = ["transferencia_solicitada", "proposta_aprovada"];

export function automationDef(id: string): AutomationDef | undefined {
  return AUTOMATION_DEFS.find((a) => a.id === id);
}

/** An automation as the screens see it. */
export type CrmAutomation = {
  id: AutomationId;
  status: AutomationStatus;
  /** Defaults merged with what was saved. */
  config: AutomationConfig;
  lastRunAt: string | null;
  lastRunSummary: AutomationRunSummary | null;
  updatedByName: string | null;
  updatedAt: string;
};

export type AutomationRunSummary = { ok: number; ignored: number; failed: number; more: boolean };

export type CrmAutomationRun = {
  id: string;
  automationId: AutomationId;
  status: "ok" | "ignorada" | "falha";
  detail: string | null;
  contactId: string | null;
  contactName: string | null;
  at: string;
};

export type CrmNotification = {
  id: string;
  kind: string;
  title: string;
  body: string | null;
  contactId: string | null;
  /** A notice about a client of Clientes ativos (opens the client). */
  clientId: string | null;
  at: string;
};

/** Daily check: is the scheduled run set up on the server (CRON_SECRET), and when did it last run. */
export type AutomationSchedule = { configured: boolean };
