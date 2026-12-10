// Leads of form campaigns in the Intelligence (asked by Vitor, dez/2026: "as
// campanhas que geram leads a partir do preenchimento de um formulário... esse
// número não está entrando no Intelligence corretamente"). A lead campaign
// counts what Ads Manager shows as its "Resultados", campaign by campaign; the
// "lead" action only when Meta didn't send that. Pure: no database, no server.
import assert from "node:assert/strict";
import { campaignLeads, groupResult, resultsByObjectiveGroup } from "../../src/lib/objective-groups";
import { sumTotals } from "../../src/lib/metrics";

const base = {
  campaignName: "x", accountId: "act_1", accountName: "Conta", status: "ACTIVE", spend: 0, impressions: 1000, clicks: 50, linkClicks: 30, reach: 500,
  conversations: null, leads: null, purchases: null, purchaseValue: null, addToCart: null, completeRegistrations: null, postEngagement: null, videoViews: null,
  videoCompletions: null, outboundClicks: null, uniqueClicks: null, estimatedAdRecallers: null, nativeResult: null, googleConversions: null,
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const camp = (over: Record<string, unknown>): any => ({ ...base, ...over });

// Meta's own form (instant form): the "lead" action and "Resultados" agree.
const instantForm = camp({ campaignId: "f1", objective: "OUTCOME_LEADS", optimizationGoal: "LEAD_GENERATION", spend: 300, leads: 10, nativeResult: { value: 10, indicator: "actions:onsite_conversion.lead_grouped" } });
// The site's form, counted by a custom conversion: no "lead" action at all.
const siteForm = camp({ campaignId: "f2", objective: "OUTCOME_LEADS", optimizationGoal: "OFFSITE_CONVERSIONS", spend: 200, leads: null, nativeResult: { value: 5, indicator: "actions:offsite_conversion.custom.123" } });

assert.equal(campaignLeads(siteForm), 5);
console.log("ok — a site-form campaign (custom conversion) counts its Resultados: 5");

const g = groupResult("leads", [instantForm, siteForm]);
assert.equal(g.value, 15);
assert.equal(g.costPerResult, 500 / 15);
console.log("ok — instant form + site form together: 15 leads (it was 10 — the site form was hidden), cost per lead over both");

const groups = resultsByObjectiveGroup([instantForm, siteForm]);
assert.equal(groups.length, 1);
assert.equal(groups[0].group, "leads");
assert.equal(groups[0].value, 15);
console.log("ok — the Visão geral's result by objective: Geração de leads, 15");

// The "lead" action can count more than Ads Manager's result (a site Lead event besides the form): Resultados wins.
const moreAction = camp({ campaignId: "f3", objective: "OUTCOME_LEADS", optimizationGoal: "LEAD_GENERATION", spend: 100, leads: 12, nativeResult: { value: 10, indicator: "actions:onsite_conversion.lead_grouped" } });
assert.equal(groupResult("leads", [moreAction]).value, 10);
console.log("ok — Resultados (10) over the \"lead\" action (12), as in Ads Manager");

// Meta didn't send Resultados (refused once for the instance): the "lead" action, as before.
const noNative = camp({ campaignId: "f4", objective: "OUTCOME_LEADS", optimizationGoal: "LEAD_GENERATION", spend: 100, leads: 7 });
assert.equal(campaignLeads(noNative), 7);
assert.equal(groupResult("leads", [noNative, siteForm]).value, 12);
console.log("ok — no Resultados: the \"lead\" action (7), still added to the site form's 5");

// Nothing at all: "Não disponível", never zero.
assert.equal(groupResult("leads", [camp({ campaignId: "f5", objective: "OUTCOME_LEADS", optimizationGoal: "LEAD_GENERATION" })]).value, null);
console.log("ok — neither: não disponível");

// A message campaign is not a lead campaign: its Resultados (conversations) never become leads.
const messages = camp({ campaignId: "m1", objective: "OUTCOME_LEADS", optimizationGoal: "CONVERSATIONS", conversations: 40, leads: 2, nativeResult: { value: 40, indicator: "actions:onsite_conversion.messaging_conversation_started_7d" } });
assert.equal(campaignLeads(messages), 2);
console.log("ok — a lead-objective campaign that optimizes conversations keeps its \"lead\" action (2), not its 40 conversations");

// The "Leads" indicator (reports, CSV): the same count, plus the "lead" action of other campaigns.
assert.equal(sumTotals([instantForm, siteForm, messages]).leads, 17);
assert.equal(sumTotals([camp({ campaignId: "t1", objective: "OUTCOME_TRAFFIC", optimizationGoal: "LINK_CLICKS" })]).leads, null);
console.log("ok — the Leads indicator: 10 + 5 + 2 = 17; nothing that reports leads: não disponível");

console.log("LEAD RESULTS PASSED");
