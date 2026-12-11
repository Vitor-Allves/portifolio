// What the Simplificado PDF leads with (the version that goes to the client):
// its result and cost cards follow what the campaigns were FOR — the same
// rule as the Visão geral and the Técnico (objective-groups.ts) — not the
// raw Meta objective alone. A message campaign in Meta's current format is
// "Engajamento" (OUTCOME_ENGAGEMENT) optimizing for conversations; read by the
// raw objective it came out as "cliques / custo por clique", and the
// Simplificado lost "Conversa iniciada" and "Custo por conversa" even with
// both ticked (asked by Vitor, dez/2026).
//
// Pure: no PDF, no fetching.

import { primaryKpiIds, type KpiId } from "./kpi-hierarchy";
import { campaignForms, objectiveGroupOf, resultsByObjectiveGroup } from "./objective-groups";
import { costPerForm, sumTotals } from "./metrics";
import type { CampaignInsight } from "./meta-ads-types";

export type SimplifiedHeadline = {
  /** The one result of the period (one kind of objective), or null when objectives are mixed. */
  result: KpiId | null;
  /** Mixed objectives with message campaigns and "Conversa iniciada" ticked: their conversations and cost, as cards. */
  conversations: { value: number; cost: number | null } | null;
  /** Mixed objectives with form campaigns and "Formulários preenchidos" ticked: their forms and cost, as cards (dez/2026). */
  forms: { value: number; cost: number | null } | null;
};

export function simplifiedHeadline(campaigns: CampaignInsight[], isAllowed: (id: KpiId) => boolean): SimplifiedHeadline {
  const groups = resultsByObjectiveGroup(campaigns);
  if (groups.length > 1) {
    const messages = groups.find((g) => g.group === "messages");
    const conversations =
      messages && messages.value !== null && messages.value > 0 && isAllowed("conversations")
        ? { value: messages.value, cost: isAllowed("costPerConversation") ? messages.costPerResult : null }
        : null;
    // The form campaigns' forms, as in the Visão geral (metrics.ts: forms and their own spend).
    const formCampaigns = campaigns.filter((c) => objectiveGroupOf(c) === "leads" && campaignForms(c) !== null);
    const formTotals = sumTotals(formCampaigns);
    const forms =
      formCampaigns.length > 0 && (formTotals.forms ?? 0) > 0 && isAllowed("forms")
        ? { value: formTotals.forms ?? 0, cost: isAllowed("costPerForm") ? costPerForm(formTotals) : null }
        : null;
    return { result: null, conversations, forms };
  }
  if (groups[0]?.group === "messages" && isAllowed("conversations")) return { result: "conversations", conversations: null, forms: null };
  return { result: primaryKpiIds(campaigns).find((id) => id !== "spend" && isAllowed(id)) ?? null, conversations: null, forms: null };
}
