// Meta Ads and Google Ads side by side in one Intelligence dataset. Google
// data enters the same shapes the dashboard and reports already use
// (meta-ads-types.ts: CampaignInsight, DailyMetrics, MetaAdAccount) so every
// filter, table, chart and report reads both platforms through one path:
//
// - Google account ids keep their "gads_" prefix (google-ads-types.ts) —
//   that prefix is what tells the two platforms apart everywhere, the same
//   id the client's account_ids list already stores;
// - Google campaign ids get the same prefix (a Google campaign id could
//   otherwise collide with a Meta one);
// - a Google campaign's "objective" is its channel type behind a GOOGLE_
//   prefix (GOOGLE_SEARCH, GOOGLE_PERFORMANCE_MAX, ...), which makes the
//   Objetivo filter, the result-kind logic and the labels work unchanged;
// - Google's conversions live in their own field, `googleConversions` —
//   never summed into Meta's "conversa iniciada", which counts a different
//   thing (decided with Vitor: results side by side, not one total).
//
// No fetching, no env access: safe from client components and the server.

import type { CampaignInsight, DailyMetrics } from "./meta-ads-types";
import { GOOGLE_ACCOUNT_PREFIX, GOOGLE_CHANNEL_LABEL, isGoogleAccountId, type GoogleCampaignInsight, type GoogleDailyMetrics } from "./google-ads-types";

export type AdPlatform = "meta" | "google";

/** Which platform the dashboard/report is narrowed to. */
export type PlatformFilter = "all" | AdPlatform;

export const PLATFORM_LABEL: Record<AdPlatform, string> = { meta: "Meta Ads", google: "Google Ads" };

export const GOOGLE_OBJECTIVE_PREFIX = "GOOGLE_";

export function platformOfAccount(accountId: string): AdPlatform {
  return isGoogleAccountId(accountId) ? "google" : "meta";
}

export function isGoogleObjective(objective: string | null): boolean {
  return objective !== null && objective.startsWith(GOOGLE_OBJECTIVE_PREFIX);
}

export function matchesPlatform(accountId: string, filter: PlatformFilter): boolean {
  return filter === "all" || platformOfAccount(accountId) === filter;
}

export function sanitizePlatformFilter(input: unknown): PlatformFilter {
  return input === "meta" || input === "google" ? input : "all";
}

/** "GOOGLE_SEARCH" → "Google · Pesquisa"; null when it isn't a Google objective. */
export function googleObjectiveLabel(objective: string | null): string | null {
  if (!isGoogleObjective(objective)) return null;
  const channel = objective!.slice(GOOGLE_OBJECTIVE_PREFIX.length);
  return `Google · ${GOOGLE_CHANNEL_LABEL[channel] ?? (channel === "OTHER" ? "Outros" : channel)}`;
}

/** The name a Google account shows under in the shared lists ("Google Ads · Clínica Sol"), same as Usuários e acessos. */
export function googleAccountDisplayName(name: string): string {
  return `Google Ads · ${name}`;
}

function googleCampaignId(id: string): string {
  return `${GOOGLE_ACCOUNT_PREFIX}${id}`;
}

/** A Google campaign in the shape every Meta consumer reads: every Meta-only metric is null ("não disponível", never zero), clicks double as link clicks (a Google ad click goes to its destination), reach is 0 and never shown for Google rows. */
export function googleCampaignToInsight(c: GoogleCampaignInsight): CampaignInsight {
  return {
    campaignId: googleCampaignId(c.campaignId),
    campaignName: c.campaignName,
    accountId: c.accountId,
    accountName: googleAccountDisplayName(c.accountName),
    objective: `${GOOGLE_OBJECTIVE_PREFIX}${c.channelType ?? "OTHER"}`,
    status: c.status,
    spend: c.spend,
    impressions: c.impressions,
    clicks: c.clicks,
    linkClicks: c.clicks,
    conversations: null,
    reach: 0,
    purchases: null,
    purchaseValue: null,
    leads: null,
    addToCart: null,
    completeRegistrations: null,
    dailyBudget: null,
    lifetimeBudget: null,
    budgetRemaining: null,
    postEngagement: null,
    videoViews: null,
    videoCompletions: null,
    videoPlays25: null,
    videoAvgWatchTimeSeconds: null,
    outboundClicks: null,
    uniqueClicks: null,
    estimatedAdRecallRate: null,
    estimatedAdRecallers: null,
    googleConversions: c.conversions,
    googleConversionsValue: c.conversionsValue,
    searchImpressionShare: c.searchImpressionShare ?? null,
    searchBudgetLostImpressionShare: c.searchBudgetLostImpressionShare ?? null,
    searchRankLostImpressionShare: c.searchRankLostImpressionShare ?? null,
  };
}

export function googleDailyToMetrics(d: GoogleDailyMetrics): DailyMetrics {
  return {
    accountId: d.accountId,
    date: d.date,
    spend: d.spend,
    impressions: d.impressions,
    clicks: d.clicks,
    linkClicks: d.clicks,
    conversations: null,
    reach: 0,
    googleConversions: d.conversions,
  };
}
