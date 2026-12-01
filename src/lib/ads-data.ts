// Server-only: the Legado Intelligence's one dataset — Meta Ads and Google
// Ads together in the DashboardData shape every screen and report already
// reads (see ad-platforms.ts for how Google rows fit it). Callers pass the
// same allowedAccountIds list as before (a session's account_ids, with
// Google accounts under their "gads_" prefix); each platform only ever sees
// its own ids, and neither one failing takes the other down:
//
// - Meta failing is still an error for the whole request (as it always was),
//   unless the scope has no Meta account at all — then Meta isn't called;
// - Google failing as a whole leaves the Meta data intact and says so in
//   `googleError`; one Google account failing goes to partialAccounts.

import { getDashboardData, previousEquivalentRange, resolvePeriodRange } from "./meta-ads";
import { getGoogleAdsDashboardData, isGoogleAdsConfigured, GoogleAdsApiError } from "./google-ads";
import { isGoogleAccountId } from "./google-ads-types";
import { googleAccountDisplayName, googleCampaignToInsight, googleDailyToMetrics } from "./ad-platforms";
import type { DashboardData, Period } from "./meta-ads-types";

const GOOGLE_GENERIC_ERROR = "Não foi possível carregar os dados do Google Ads agora.";

function emptyDashboard(period: Period, compare: boolean): DashboardData {
  const resolvedRange = resolvePeriodRange(period);
  return {
    period,
    resolvedRange,
    accounts: [],
    campaigns: [],
    adSets: [],
    ads: [],
    daily: [],
    accountReach: [],
    audience: [],
    regions: [],
    platforms: [],
    placements: [],
    devices: [],
    countries: [],
    hours: [],
    comparison: compare
      ? { period: previousEquivalentRange(resolvedRange), campaigns: [], adSets: [], daily: [], accountReach: [] }
      : null,
    partialAccounts: [],
    generatedAt: new Date().toISOString(),
  };
}

export async function getAdsDashboardData(
  period: Period,
  allowedAccountIds?: string[],
  options: { compare?: boolean } = {}
): Promise<DashboardData> {
  const compare = Boolean(options.compare);
  const wantsMeta = allowedAccountIds === undefined || allowedAccountIds.some((id) => !isGoogleAccountId(id));
  const wantsGoogle = isGoogleAdsConfigured() && (allowedAccountIds === undefined || allowedAccountIds.some(isGoogleAccountId));

  const [meta, google] = await Promise.all([
    wantsMeta ? getDashboardData(period, allowedAccountIds, { compare }) : Promise.resolve(emptyDashboard(period, compare)),
    wantsGoogle
      ? getGoogleAdsDashboardData(period, allowedAccountIds, { compare }).then(
          (data) => ({ data, error: null }),
          (error: unknown) => ({ data: null, error })
        )
      : Promise.resolve(null),
  ]);

  if (!google) return meta;
  if (!google.data) {
    console.error("[ads-data] Google Ads unavailable", google.error);
    return { ...meta, googleError: google.error instanceof GoogleAdsApiError ? google.error.message : GOOGLE_GENERIC_ERROR };
  }
  const g = google.data;
  if (!g.configured || g.accounts.length === 0) return meta;

  const comparison: DashboardData["comparison"] =
    compare && g.comparison
      ? {
          period: meta.comparison?.period ?? g.comparison.period,
          campaigns: [...(meta.comparison?.campaigns ?? []), ...g.comparison.campaigns.map(googleCampaignToInsight)],
          adSets: meta.comparison?.adSets ?? [],
          daily: [...(meta.comparison?.daily ?? []), ...g.comparison.daily.map(googleDailyToMetrics)],
          accountReach: meta.comparison?.accountReach ?? [],
        }
      : meta.comparison;

  return {
    ...meta,
    accounts: [...meta.accounts, ...g.accounts.map((a) => ({ id: a.id, name: googleAccountDisplayName(a.name) }))],
    campaigns: [...meta.campaigns, ...g.campaigns.map(googleCampaignToInsight)],
    daily: [...meta.daily, ...g.daily.map(googleDailyToMetrics)],
    comparison,
    partialAccounts: [...meta.partialAccounts, ...g.partialAccounts.map((a) => ({ id: a.id, name: googleAccountDisplayName(a.name) }))],
    google: g.breakdowns,
  };
}
