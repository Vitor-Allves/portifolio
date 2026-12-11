// What each campaign was really FOR, so its results are read in their own
// unit and never added to another objective's (asked by João and Vitor,
// dez/2026): a follower is not a lead, a person reached is not a click.
//
// Meta's objective alone isn't enough — "Engajamento" (OUTCOME_ENGAGEMENT)
// covers message campaigns, follower/profile campaigns, post engagement and
// video views alike. What the campaign optimizes for lives on its ad sets
// (`optimization_goal`, read with the ad sets in meta-ads.ts), so that decides
// first; the objective only when the goal isn't known.
//
// Each group's result is the metric this app already reads for it
// (conversations, leads, link clicks, reach, purchases, post engagement,
// video views, Google conversions). Where there is no such metric — followers,
// profile visits, app installs, anything else — Meta's own "Resultados"
// (the same number as in Ads Manager, `nativeResult`) is used when Meta sends
// it, and "Não disponível" when it doesn't: never a number from another kind.
//
// Pure and client-safe.

import type { CampaignInsight } from "./meta-ads-types";
import { isGoogleObjective } from "./ad-platforms";

export type ObjectiveGroup = "messages" | "leads" | "sales" | "traffic" | "followers" | "engagement" | "video" | "awareness" | "app" | "google" | "other";

/** The order groups are listed in (reports, cards). */
export const OBJECTIVE_GROUP_ORDER: ObjectiveGroup[] = ["messages", "leads", "sales", "traffic", "followers", "engagement", "video", "awareness", "app", "google", "other"];

type GroupInfo = {
  /** What the campaigns were for. */
  label: string;
  /** The result, singular/plural, lowercase ("conversa iniciada"). */
  one: string;
  many: string;
  costLabel: string;
  /** One sentence for the report: what one result is. */
  explanation: string;
};

export const OBJECTIVE_GROUP_INFO: Record<ObjectiveGroup, GroupInfo> = {
  messages: {
    label: "Mensagens",
    one: "conversa iniciada",
    many: "conversas iniciadas",
    costLabel: "Custo por conversa",
    explanation: "Cada resultado é uma pessoa que começou uma conversa pelo WhatsApp, Messenger ou Direct a partir do anúncio.",
  },
  leads: {
    label: "Geração de leads",
    one: "lead",
    many: "leads",
    costLabel: "Custo por lead",
    explanation: "Cada resultado é um cadastro (formulário do anúncio ou do site) com os dados de contato da pessoa.",
  },
  sales: {
    label: "Vendas",
    one: "compra",
    many: "compras",
    costLabel: "Custo por compra",
    explanation: "Cada resultado é uma compra registrada pelo Pixel/API de Conversões no site.",
  },
  traffic: {
    label: "Tráfego",
    one: "clique no link",
    many: "cliques no link",
    costLabel: "Custo por clique no link",
    explanation: "Cada resultado é um clique que levou a pessoa ao destino do anúncio (site, WhatsApp, perfil...).",
  },
  followers: {
    label: "Seguidores e perfil",
    one: "resultado",
    many: "resultados",
    costLabel: "Custo por resultado",
    explanation: "Campanhas para ganhar seguidores, curtidas na página ou visitas ao perfil — o resultado é o que a Meta conta para esse objetivo.",
  },
  engagement: {
    label: "Engajamento",
    one: "engajamento com a publicação",
    many: "engajamentos com a publicação",
    costLabel: "Custo por engajamento",
    explanation: "Cada resultado é uma interação com o anúncio: curtida, comentário, compartilhamento, salvamento ou clique.",
  },
  video: {
    label: "Visualizações de vídeo",
    one: "visualização",
    many: "visualizações",
    costLabel: "Custo por visualização",
    explanation: "Cada resultado é uma visualização do vídeo do anúncio.",
  },
  awareness: {
    label: "Reconhecimento de marca",
    one: "pessoa alcançada",
    many: "pessoas alcançadas",
    costLabel: "Custo por mil pessoas alcançadas",
    explanation: "O resultado é quantas pessoas viram o anúncio (alcance); o custo é por mil pessoas alcançadas.",
  },
  app: {
    label: "Aplicativo",
    one: "resultado",
    many: "resultados",
    costLabel: "Custo por resultado",
    explanation: "Campanhas de instalação ou uso de aplicativo — o resultado é o que a Meta conta para esse objetivo.",
  },
  google: {
    label: "Google Ads",
    one: "conversão",
    many: "conversões",
    costLabel: "Custo por conversão",
    explanation: "Cada resultado é uma conversão configurada na conta do Google Ads (formulário, ligação, WhatsApp, compra...).",
  },
  other: {
    label: "Outros objetivos",
    one: "resultado",
    many: "resultados",
    costLabel: "Custo por resultado",
    explanation: "Campanhas com um objetivo que não está nos grupos acima — o resultado é o que a Meta conta para cada uma.",
  },
};

// Ad set optimization goals (Marketing API `optimization_goal`).
const GOAL_GROUP: Record<string, ObjectiveGroup> = {
  CONVERSATIONS: "messages",
  MESSAGING_PURCHASE_CONVERSION: "messages",
  MESSAGING_APPOINTMENT_CONVERSION: "messages",
  REPLIES: "messages",
  LEAD_GENERATION: "leads",
  QUALITY_LEAD: "leads",
  QUALITY_CALL: "leads",
  MEANINGFUL_CALL_ATTEMPT: "leads",
  LINK_CLICKS: "traffic",
  LANDING_PAGE_VIEWS: "traffic",
  PAGE_LIKES: "followers",
  PROFILE_VISIT: "followers",
  VISIT_INSTAGRAM_PROFILE: "followers",
  PROFILE_AND_PAGE_ENGAGEMENT: "followers",
  SUBSCRIBERS: "followers",
  POST_ENGAGEMENT: "engagement",
  ENGAGED_USERS: "engagement",
  EVENT_RESPONSES: "engagement",
  THRUPLAY: "video",
  TWO_SECOND_CONTINUOUS_VIDEO_VIEWS: "video",
  REACH: "awareness",
  IMPRESSIONS: "awareness",
  AD_RECALL_LIFT: "awareness",
  APP_INSTALLS: "app",
  APP_INSTALLS_AND_OFFSITE_CONVERSIONS: "app",
  IN_APP_VALUE: "app",
};

// Campaign objectives (legacy and ODAX), when the goal isn't known.
const OBJECTIVE_GROUP: Record<string, ObjectiveGroup> = {
  MESSAGES: "messages",
  OUTCOME_LEADS: "leads",
  LEAD_GENERATION: "leads",
  OUTCOME_SALES: "sales",
  CONVERSIONS: "sales",
  PRODUCT_CATALOG_SALES: "sales",
  OUTCOME_TRAFFIC: "traffic",
  LINK_CLICKS: "traffic",
  STORE_VISITS: "traffic",
  PAGE_LIKES: "followers",
  POST_ENGAGEMENT: "engagement",
  OUTCOME_ENGAGEMENT: "engagement",
  VIDEO_VIEWS: "video",
  OUTCOME_AWARENESS: "awareness",
  BRAND_AWARENESS: "awareness",
  REACH: "awareness",
  OUTCOME_APP_PROMOTION: "app",
  APP_INSTALLS: "app",
};

type Classifiable = Pick<CampaignInsight, "objective" | "conversations"> & { optimizationGoal?: string | null };

export function objectiveGroupOf(c: Classifiable): ObjectiveGroup {
  if (isGoogleObjective(c.objective)) return "google";
  const byGoal = c.optimizationGoal ? GOAL_GROUP[c.optimizationGoal] : undefined;
  if (byGoal) return byGoal;
  // Value/offsite-conversion goals serve both lead and sales campaigns: the objective tells which.
  if (c.optimizationGoal && (c.optimizationGoal === "OFFSITE_CONVERSIONS" || c.optimizationGoal === "VALUE")) {
    return c.objective === "OUTCOME_LEADS" || c.objective === "LEAD_GENERATION" ? "leads" : "sales";
  }
  const byObjective = c.objective ? OBJECTIVE_GROUP[c.objective] : undefined;
  // An Engajamento campaign whose goal we couldn't read: if it started
  // conversations it was a message campaign (the most common use here).
  if (byObjective === "engagement" && c.objective === "OUTCOME_ENGAGEMENT" && (c.conversations ?? 0) > 0) return "messages";
  return byObjective ?? "other";
}

/** The unit of a native Meta result, from its indicator ("actions:like" → curtidas na página). null = keep the group's own words. */
function nativeUnit(indicator: string | null | undefined): { one: string; many: string } | null {
  if (!indicator) return null;
  const i = indicator.toLowerCase();
  if (i.includes("follow")) return { one: "seguidor", many: "seguidores" };
  if (i.endsWith(":like") || i.includes("page_like") || i.includes("page_fan")) return { one: "curtida na página", many: "curtidas na página" };
  if (i.includes("profile_visit") || i.includes("profile_view")) return { one: "visita ao perfil", many: "visitas ao perfil" };
  if (i.includes("app_install") || i.includes("mobile_app_install")) return { one: "instalação", many: "instalações" };
  if (i.includes("thruplay") || i.includes("video")) return { one: "visualização", many: "visualizações" };
  return null;
}

type ResultRow = CampaignInsight & { optimizationGoal?: string | null };

/**
 * A campaign's leads. A lead campaign (group "leads": a form — Meta's own or
 * the site's — or a call) counts what Ads Manager shows as its "Resultados"
 * (`nativeResult`), campaign by campaign; Meta's "lead" action only when Meta
 * didn't send that. Any other campaign: the "lead" action, as before.
 *
 * Asked by Vitor (dez/2026: "as campanhas que geram leads a partir do
 * preenchimento de um formulário... esse número não está entrando no
 * Intelligence corretamente"): the "lead" action is only Meta's standard
 * Lead event — a site form counted by a custom conversion, "Contato" or
 * "Cadastro" never has it — and a group fell back to "Resultados" only when
 * NO campaign in it had the action, so one instant-form campaign hid every
 * site-form campaign next to it.
 */
export function campaignLeads(c: ResultRow): number | null {
  if (c.nativeResult && objectiveGroupOf(c) === "leads") return c.nativeResult.value;
  return c.leads;
}

/** Lead campaigns that count calls, not forms. */
const CALL_GOALS = new Set(["QUALITY_CALL", "MEANINGFUL_CALL_ATTEMPT"]);

/**
 * "Formulários preenchidos" of a campaign — apart from "Conversa iniciada"
 * (asked by Vitor, dez/2026: "para ter diferença ali o que é conversa
 * iniciada, o que é formulário preenchido"). A lead campaign counts its
 * leads as Ads Manager shows them (campaignLeads: Meta's own form or the
 * site's, by the Lead event or a custom conversion), except one that counts
 * calls; any other campaign, Meta's "lead" action (a site form reached from a
 * traffic campaign, say). Never a message campaign: its contacts are the
 * conversations. null = nothing in this campaign reports forms.
 */
export function campaignForms(c: ResultRow): number | null {
  if (isGoogleObjective(c.objective)) return null;
  const group = objectiveGroupOf(c);
  if (group === "messages") return null;
  if (group === "leads") return c.optimizationGoal && CALL_GOALS.has(c.optimizationGoal) ? null : campaignLeads(c);
  return c.leads;
}

function sumOrNull(values: (number | null | undefined)[]): number | null {
  let seen = false;
  let total = 0;
  for (const v of values) {
    if (typeof v === "number" && Number.isFinite(v)) {
      seen = true;
      total += v;
    }
  }
  return seen ? total : null;
}

export type GroupResult = {
  group: ObjectiveGroup;
  campaigns: number;
  spend: number;
  impressions: number;
  clicks: number;
  /** null = "Não disponível" (Meta doesn't report it for these campaigns), never zero. */
  value: number | null;
  costPerResult: number | null;
  unit: { one: string; many: string };
};

/** The result of a set of campaigns that share one group (or of one campaign). */
export function groupResult(group: ObjectiveGroup, campaigns: ResultRow[]): GroupResult {
  const spend = campaigns.reduce((s, c) => s + c.spend, 0);
  const impressions = campaigns.reduce((s, c) => s + c.impressions, 0);
  const clicks = campaigns.reduce((s, c) => s + c.clicks, 0);
  const native = () => sumOrNull(campaigns.map((c) => c.nativeResult?.value));
  let value: number | null;
  switch (group) {
    case "messages":
      value = sumOrNull(campaigns.map((c) => c.conversations));
      break;
    case "leads":
      value = sumOrNull(campaigns.map(campaignLeads));
      break;
    case "sales":
      value = sumOrNull(campaigns.map((c) => c.purchases)) ?? native();
      break;
    case "traffic":
      value = campaigns.length > 0 ? campaigns.reduce((s, c) => s + c.linkClicks, 0) : null;
      break;
    case "engagement":
      value = sumOrNull(campaigns.map((c) => c.postEngagement)) ?? native();
      break;
    case "video":
      value = native() ?? sumOrNull(campaigns.map((c) => c.videoViews));
      break;
    case "awareness":
      value = campaigns.length > 0 ? campaigns.reduce((s, c) => s + c.reach, 0) : null;
      break;
    case "google":
      value = sumOrNull(campaigns.map((c) => c.googleConversions));
      break;
    default:
      value = native();
  }
  const costPerResult = value !== null && value > 0 ? (group === "awareness" ? (spend / value) * 1000 : spend / value) : null;
  // Followers/app/other read Meta's own result: name it by what Meta counted
  // when every campaign counted the same thing.
  let unit = { one: OBJECTIVE_GROUP_INFO[group].one, many: OBJECTIVE_GROUP_INFO[group].many };
  if (group === "followers" || group === "app" || group === "other") {
    const units = new Set(campaigns.map((c) => JSON.stringify(nativeUnit(c.nativeResult?.indicator))));
    const only = units.size === 1 ? (JSON.parse([...units][0]) as { one: string; many: string } | null) : null;
    if (only) unit = only;
  }
  return { group, campaigns: campaigns.length, spend, impressions, clicks, value, costPerResult, unit };
}

/** One entry per group present, in OBJECTIVE_GROUP_ORDER. */
export function resultsByObjectiveGroup(campaigns: ResultRow[]): GroupResult[] {
  const byGroup = new Map<ObjectiveGroup, ResultRow[]>();
  for (const c of campaigns) {
    const g = objectiveGroupOf(c);
    const list = byGroup.get(g) ?? [];
    list.push(c);
    byGroup.set(g, list);
  }
  return OBJECTIVE_GROUP_ORDER.filter((g) => byGroup.has(g)).map((g) => groupResult(g, byGroup.get(g)!));
}

/** "320 seguidores", "1 lead", "60,5 conversões". */
export function resultPhrase(r: Pick<GroupResult, "value" | "unit" | "group">): string {
  if (r.value === null) return "Não disponível";
  const digits = r.group === "google" ? 1 : 0;
  const n = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: digits }).format(digits === 0 ? Math.round(r.value) : r.value);
  return `${n} ${r.value === 1 ? r.unit.one : r.unit.many}`;
}
