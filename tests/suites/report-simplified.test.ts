// What the Simplificado PDF leads with (asked by Vitor, dez/2026: it came out
// with "cliques / custo por clique" and without "Conversa iniciada" and "Custo
// por conversa", even with both ticked, for message campaigns in Meta's
// current format — "Engajamento" optimizing for conversations). Pure: no
// database, no server.
import assert from "node:assert/strict";
import { simplifiedHeadline } from "../../src/lib/report-simplified";
import type { KpiId } from "../../src/lib/kpi-hierarchy";

const base = {
  campaignName: "x", accountId: "act_1", accountName: "Conta", status: "ACTIVE", spend: 0, impressions: 1000, clicks: 50, linkClicks: 30, reach: 500,
  conversations: null, leads: null, purchases: null, purchaseValue: null, postEngagement: null, videoViews: null, nativeResult: null, googleConversions: null,
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const camp = (over: Record<string, unknown>): any => ({ ...base, ...over });
const all = () => true;
const only = (...ids: KpiId[]) => (id: KpiId) => ids.includes(id);

// Alta Tensão: one "Engajamento" campaign that started conversations (its goal unread).
const altaTensao = [camp({ campaignId: "c1", objective: "OUTCOME_ENGAGEMENT", spend: 191.66, conversations: 1 })];
assert.deepEqual(simplifiedHeadline(altaTensao, all), { result: "conversations", conversations: null, forms: null });
console.log("ok — an Engajamento campaign that starts conversations leads with conversations (and so their cost), not clicks");

// Same with the goal read from its ad sets.
const byGoal = [camp({ campaignId: "c2", objective: "OUTCOME_ENGAGEMENT", optimizationGoal: "CONVERSATIONS", spend: 500, conversations: 96 })];
assert.equal(simplifiedHeadline(byGoal, all).result, "conversations");
console.log("ok — …and when the goal (CONVERSATIONS) is known");

// Conversa iniciada not ticked: back to what was ticked.
assert.equal(simplifiedHeadline(altaTensao, only("spend", "clicks", "cpc")).result, "clicks");
console.log("ok — conversations not ticked: the result is what was ticked (clicks)");

// Legacy MESSAGES objective, a traffic campaign, a reach campaign — as before.
assert.equal(simplifiedHeadline([camp({ campaignId: "c3", objective: "MESSAGES", spend: 10, conversations: 4 })], all).result, "conversations");
assert.equal(simplifiedHeadline([camp({ campaignId: "c4", objective: "OUTCOME_TRAFFIC", optimizationGoal: "LINK_CLICKS", spend: 10 })], all).result, "clicks");
assert.equal(simplifiedHeadline([camp({ campaignId: "c5", objective: "OUTCOME_AWARENESS", optimizationGoal: "REACH", spend: 10 })], all).result, "reach");
console.log("ok — legacy Mensagens, Tráfego and Reconhecimento as before");

// Several objectives (Facility: messages + followers): no single result, but the message campaigns'
// conversations and their own cost when ticked.
const mixed = [
  camp({ campaignId: "c6", objective: "OUTCOME_ENGAGEMENT", optimizationGoal: "CONVERSATIONS", spend: 960, conversations: 96 }),
  camp({ campaignId: "c7", objective: "OUTCOME_ENGAGEMENT", optimizationGoal: "PROFILE_AND_PAGE_ENGAGEMENT", spend: 40, nativeResult: { value: 80, indicator: "actions:instagram_profile_follow" } }),
];
assert.deepEqual(simplifiedHeadline(mixed, all), { result: null, conversations: { value: 96, cost: 10 }, forms: null });
assert.deepEqual(simplifiedHeadline(mixed, only("spend", "conversations")), { result: null, conversations: { value: 96, cost: null }, forms: null });
assert.deepEqual(simplifiedHeadline(mixed, only("spend", "clicks")), { result: null, conversations: null, forms: null });
console.log("ok — several objectives: the conversations of the message campaigns (R$ 10 each, their own spend), only when ticked");

// Formulários preenchidos (dez/2026): messages + a form campaign — the forms and their own cost, apart from the conversations.
const withForms = [
  camp({ campaignId: "m1", objective: "OUTCOME_ENGAGEMENT", optimizationGoal: "CONVERSATIONS", spend: 960, conversations: 96 }),
  camp({ campaignId: "f1", objective: "OUTCOME_LEADS", optimizationGoal: "OFFSITE_CONVERSIONS", spend: 270, nativeResult: { value: 9, indicator: "actions:offsite_conversion.custom.555" } }),
];
assert.deepEqual(simplifiedHeadline(withForms, all), { result: null, conversations: { value: 96, cost: 10 }, forms: { value: 9, cost: 30 } });
assert.deepEqual(simplifiedHeadline(withForms, only("spend", "conversations", "forms")).forms, { value: 9, cost: null });
assert.equal(simplifiedHeadline(withForms, only("spend", "conversations")).forms, null);
console.log("ok — several objectives with a form campaign: its 9 forms at R$ 30 each, apart from the 96 conversations; only when ticked");
// Only form campaigns: the forms lead.
assert.equal(simplifiedHeadline([withForms[1]], all).result, "forms");
console.log("ok — only form campaigns: the result is Formulários preenchidos");

console.log("REPORT SIMPLIFIED PASSED");
