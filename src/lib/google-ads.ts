// Server-only client for the Google Ads API (REST transport). Never import
// this from a "use client" component — it reads the GOOGLE_ADS_* secrets,
// which must never reach the browser.
//
// Auth mirrors the Meta integration's "one long-lived credential set once,
// no login flow inside the app" model: an OAuth refresh token generated a
// single time outside the app (see docs/google-ads-setup.md) is exchanged
// here for a short-lived access token as needed.
//
// No developer token: Google retired them on 2026-09-09. API access (Test /
// Explorer / Basic / Standard) now belongs to the Google Cloud project that
// owns the OAuth client, and Google has said a future major version will
// reject requests that still carry the developer-token header, so it is
// never sent.
//
// Setup guide: docs/google-ads-setup.md

import type { CampaignStatus, DateRange, Period } from "./meta-ads-types";
import { resolvePeriodRange, previousEquivalentRange } from "./meta-ads";
import {
  customerIdFromAccountId,
  isGoogleAccountId,
  toGoogleAccountId,
  type GoogleAdRow,
  type GoogleAdGroupRow,
  type GoogleAdsAccount,
  type GoogleAdsDashboardData,
  type GoogleBreakdowns,
  type GoogleCampaignDetail,
  type GoogleCampaignInsight,
  type GoogleConversionActionRow,
  type GoogleDailyMetrics,
  type GoogleDayRow,
  type GoogleHourRow,
  type GoogleKeywordRow,
  type GoogleRegionRow,
  type GoogleSearchTermRow,
  type GoogleSegmentMetrics,
} from "./google-ads-types";

// Overridable without a deploy-time code change: Google sunsets each major
// version roughly a year after release, so bumping this is routine.
const DEFAULT_API_VERSION = "v26";
// Automated tests only (tests/run.sh): GOOGLE_ADS_BASE_URL points both the
// OAuth token exchange and the API at a fake local server. Ignored on Vercel.
const TEST_BASE_URL = (!process.env.VERCEL && process.env.GOOGLE_ADS_BASE_URL) || null;
const API_HOST = TEST_BASE_URL ?? "https://googleads.googleapis.com";
const TOKEN_URL = TEST_BASE_URL ? `${TEST_BASE_URL}/token` : "https://oauth2.googleapis.com/token";
// Google returns at most 10,000 rows per page; no account this dashboard
// reads comes anywhere near this many, it only guards against a runaway loop.
const MAX_PAGES = 50;

export class GoogleAdsApiError extends Error {
  constructor(
    message: string,
    readonly cause?: unknown
  ) {
    super(message);
    this.name = "GoogleAdsApiError";
  }
}

export class GoogleAdsConfigError extends GoogleAdsApiError {
  constructor(missing: string[]) {
    super(`Missing required env var(s): ${missing.join(", ")}`);
    this.name = "GoogleAdsConfigError";
  }
}

const REQUIRED_VARS = [
  "GOOGLE_ADS_CLIENT_ID",
  "GOOGLE_ADS_CLIENT_SECRET",
  "GOOGLE_ADS_REFRESH_TOKEN",
] as const;

type GoogleAdsConfig = {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  // The manager (MCC) account the refresh token's user reaches client
  // accounts through. null = the user has direct access to each account.
  loginCustomerId: string | null;
  apiVersion: string;
};

export function isGoogleAdsConfigured(): boolean {
  return REQUIRED_VARS.every((name) => Boolean(process.env[name]));
}

/** "123-456-7890" (as Google Ads shows it) → "1234567890" (as the API expects it). */
function normalizeCustomerId(raw: string | undefined): string {
  return (raw ?? "").replace(/\D/g, "");
}

function getConfig(): GoogleAdsConfig {
  const missing = REQUIRED_VARS.filter((name) => !process.env[name]);
  if (missing.length > 0) throw new GoogleAdsConfigError(missing);
  return {
    clientId: process.env.GOOGLE_ADS_CLIENT_ID!,
    clientSecret: process.env.GOOGLE_ADS_CLIENT_SECRET!,
    refreshToken: process.env.GOOGLE_ADS_REFRESH_TOKEN!,
    loginCustomerId: normalizeCustomerId(process.env.GOOGLE_ADS_LOGIN_CUSTOMER_ID) || null,
    apiVersion: process.env.GOOGLE_ADS_API_VERSION || DEFAULT_API_VERSION,
  };
}

// Access tokens live ~1h; reused across requests within a warm instance so
// every dashboard load doesn't pay an extra OAuth round-trip.
let cachedToken: { value: string; expiresAt: number } | null = null;

async function getAccessToken(config: GoogleAdsConfig): Promise<string> {
  if (cachedToken && cachedToken.expiresAt - 60_000 > Date.now()) return cachedToken.value;

  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      client_id: config.clientId,
      client_secret: config.clientSecret,
      refresh_token: config.refreshToken,
    }),
    cache: "no-store",
  });
  const body = (await res.json().catch(() => null)) as { access_token?: string; expires_in?: number; error?: string } | null;
  if (!res.ok || !body?.access_token) {
    throw new GoogleAdsApiError(
      `Não foi possível renovar o acesso ao Google Ads (OAuth ${res.status}${body?.error ? `: ${body.error}` : ""}). Verifique o refresh token e o client ID/secret.`
    );
  }
  cachedToken = { value: body.access_token, expiresAt: Date.now() + (Number(body.expires_in) || 3600) * 1000 };
  return cachedToken.value;
}

type GoogleAdsErrorBody = {
  error?: {
    code?: number;
    message?: string;
    details?: { errors?: { message?: string; errorCode?: Record<string, string> }[] }[];
  };
};

// The setup problems a Legado admin can actually fix, in Portuguese and
// pointing at where to fix them. Anything else keeps Google's own message.
const KNOWN_ERRORS: Record<string, string> = {
  CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION:
    "o projeto do Google Cloud ainda está no nível de acesso de teste, que só lê contas de teste. Peça o nível Explorer em Google Cloud → Google Ads API → Upgrade access level (docs/google-ads-setup.md).",
  USER_PERMISSION_DENIED:
    "a conta Google que gerou o refresh token não tem acesso a essa conta de anúncios pela conta de administrador informada em GOOGLE_ADS_LOGIN_CUSTOMER_ID.",
};

/** Google's REST errors bury the actually-useful message inside error.details[].errors[] — surface that first (translated when it's a known setup problem). */
function describeApiError(status: number, body: unknown): string {
  const err = (body as GoogleAdsErrorBody | null)?.error;
  const errors = err?.details?.flatMap((d) => d.errors ?? []) ?? [];
  const known = errors.flatMap((e) => Object.values(e.errorCode ?? {})).find((code) => code in KNOWN_ERRORS);
  if (known) return `Google Ads: ${KNOWN_ERRORS[known]}`;
  const detailed = errors.find((e) => e.message)?.message;
  return `Google Ads API ${status}: ${detailed ?? err?.message ?? "erro desconhecido"}`;
}

function apiHeaders(config: GoogleAdsConfig, accessToken: string): Record<string, string> {
  return {
    Authorization: `Bearer ${accessToken}`,
    "Content-Type": "application/json",
    ...(config.loginCustomerId ? { "login-customer-id": config.loginCustomerId } : {}),
  };
}

// Every GAQL answer is reused for 15 minutes within a warm instance (the
// Meta side refreshes a current period every 5 minutes, but Google can't
// afford it — see below): the
// Visão geral reads Google on every load now, and each query counts against
// the Cloud project's daily operations (2,880/day on real accounts at the
// Explorer level). Google's own numbers lag by hours anyway. Only successful
// answers are kept; the map is bounded so a long-lived instance can't grow
// it without limit.
const SEARCH_TTL_MS = 15 * 60_000;
const SEARCH_CACHE_MAX = 500;
const searchCache = new Map<string, { rows: unknown[]; expiresAt: number }>();

/** Runs one GAQL query against one customer, following nextPageToken until exhausted (answer reused for 15 min). */
async function searchAll<T>(config: GoogleAdsConfig, customerId: string, query: string): Promise<T[]> {
  const key = `${config.apiVersion}|${config.loginCustomerId ?? ""}|${customerId}|${query}`;
  const hit = searchCache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.rows as T[];
  const rows = await searchAllUncached<T>(config, customerId, query);
  if (searchCache.size >= SEARCH_CACHE_MAX) {
    const now = Date.now();
    for (const [k, v] of searchCache) if (v.expiresAt <= now) searchCache.delete(k);
    if (searchCache.size >= SEARCH_CACHE_MAX) searchCache.delete(searchCache.keys().next().value!);
  }
  searchCache.set(key, { rows, expiresAt: Date.now() + SEARCH_TTL_MS });
  return rows;
}

async function searchAllUncached<T>(config: GoogleAdsConfig, customerId: string, query: string): Promise<T[]> {
  const accessToken = await getAccessToken(config);
  const url = `${API_HOST}/${config.apiVersion}/customers/${customerId}/googleAds:search`;
  const rows: T[] = [];
  let pageToken: string | undefined;

  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await fetch(url, {
      method: "POST",
      headers: apiHeaders(config, accessToken),
      body: JSON.stringify(pageToken ? { query, pageToken } : { query }),
      cache: "no-store",
    });
    const body = (await res.json().catch(() => null)) as { results?: T[]; nextPageToken?: string } | null;
    if (!res.ok) throw new GoogleAdsApiError(describeApiError(res.status, body));
    rows.push(...(body?.results ?? []));
    pageToken = body?.nextPageToken || undefined;
    if (!pageToken) break;
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

type CustomerClientRow = {
  customerClient?: { id?: string; descriptiveName?: string; currencyCode?: string };
};

type CustomerRow = {
  customer?: { id?: string; descriptiveName?: string; currencyCode?: string; manager?: boolean };
};

function accountFrom(id: string, name: string | undefined, currencyCode: string | undefined): GoogleAdsAccount {
  return { id: toGoogleAccountId(id), customerId: id, name: name || `Conta ${id}`, currencyCode: currencyCode ?? null };
}

/**
 * Every client (non-manager) account the configured credentials can read.
 * With a manager account set, that's every enabled account anywhere in its
 * hierarchy (customer_client includes all levels, not just direct
 * children); without one, every account the OAuth user was invited to
 * directly. Only ENABLED accounts — a canceled/suspended account can't be
 * queried at all (the API rejects it), so listing it would only ever
 * produce an error row.
 */
export async function listGoogleAdsAccounts(): Promise<GoogleAdsAccount[]> {
  if (cachedAccounts && cachedAccounts.expiresAt > Date.now()) return cachedAccounts.value;
  const accounts = await fetchGoogleAdsAccounts();
  cachedAccounts = { value: accounts, expiresAt: Date.now() + ACCOUNTS_TTL_MS };
  return accounts;
}

/**
 * Aviso de lead de cliente (dez/2026): each account's conversions today. One
 * small query per account, reused for 15 minutes like every Google answer
 * (the project's daily operations are few) — Google counts a conversion
 * hours late anyway. Whole conversions only (attribution can split one).
 * Not configured: none. An account that fails is left out.
 */
export async function getTodayConversionCounts(day?: string): Promise<{ accountId: string; accountName: string; leads: number }[]> {
  // Always the explicit day of Brasília ("YYYY-MM-DD"; today unless one is given), never Google's
  // "TODAY" — that is the account's own calendar (see getTodayLeadCounts, meta-ads.ts).
  const date =
    day && /^\d{4}-\d{2}-\d{2}$/.test(day)
      ? day
      : new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const when = `segments.date = '${date}'`;
  if (!isGoogleAdsConfigured()) return [];
  const config = getConfig();
  const accounts = await listGoogleAdsAccounts();
  const settled = await Promise.allSettled(
    accounts.map(async (a) => {
      const rows = await searchAll<{ customer?: { timeZone?: string }; metrics?: { conversions?: number | string } }>(
        config,
        a.customerId,
        `SELECT customer.time_zone, metrics.conversions FROM customer WHERE ${when}`
      );
      const total = rows.reduce((sum, r) => sum + Number(r.metrics?.conversions ?? 0), 0);
      return { accountId: a.id, accountName: a.name, leads: Math.floor(total + 1e-9), timeZone: rows[0]?.customer?.timeZone ?? null };
    })
  );
  const read = settled.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
  if (!googleTimeZonesLogged && read.length > 0) {
    googleTimeZonesLogged = true;
    const other = read.filter((a) => a.timeZone && a.timeZone !== "America/Sao_Paulo");
    console.info(
      `[google-ads] account time zones: ${read.length - other.length} of ${read.length} in America/Sao_Paulo (or not said)` +
        (other.length ? `; others: ${other.map((a) => `${a.accountName} = ${a.timeZone}`).join(", ")}` : "")
    );
  }
  return read.map(({ accountId, accountName, leads }) => ({ accountId, accountName, leads }));
}

// Once per instance: which Google accounts don't count their days in Brasília's time (dez/2026).
let googleTimeZonesLogged = false;

// The account list changes only when a client account is linked to or
// unlinked from the manager account, while every dashboard load needs it —
// and every query counts against the Cloud project's daily operations
// (2,880/day on production accounts at the Explorer level). Five minutes
// within a warm instance keeps that cost down; a newly linked account shows
// up at most five minutes late.
const ACCOUNTS_TTL_MS = 5 * 60_000;
let cachedAccounts: { value: GoogleAdsAccount[]; expiresAt: number } | null = null;

async function fetchGoogleAdsAccounts(): Promise<GoogleAdsAccount[]> {
  const config = getConfig();

  if (config.loginCustomerId) {
    // Uncached here: the account list has its own 5-minute window (above),
    // so a newly linked account never waits for the 15-minute report cache.
    const rows = await searchAllUncached<CustomerClientRow>(
      config,
      config.loginCustomerId,
      "SELECT customer_client.id, customer_client.descriptive_name, customer_client.currency_code FROM customer_client WHERE customer_client.manager = FALSE AND customer_client.status = 'ENABLED'"
    );
    return rows
      .filter((r) => r.customerClient?.id)
      .map((r) => accountFrom(r.customerClient!.id!, r.customerClient!.descriptiveName, r.customerClient!.currencyCode))
      .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  }

  const accessToken = await getAccessToken(config);
  const res = await fetch(`${API_HOST}/${config.apiVersion}/customers:listAccessibleCustomers`, {
    headers: apiHeaders(config, accessToken),
    cache: "no-store",
  });
  const body = (await res.json().catch(() => null)) as { resourceNames?: string[] } | null;
  if (!res.ok) throw new GoogleAdsApiError(describeApiError(res.status, body));
  const customerIds = (body?.resourceNames ?? []).map((name) => name.replace("customers/", ""));

  const settled = await Promise.allSettled(
    customerIds.map((id) =>
      searchAllUncached<CustomerRow>(config, id, "SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.manager FROM customer")
    )
  );
  const accounts: GoogleAdsAccount[] = [];
  settled.forEach((result, i) => {
    if (result.status === "rejected") {
      console.error(`[google-ads] could not read customer ${customerIds[i]}`, result.reason);
      return;
    }
    const customer = result.value[0]?.customer;
    if (!customer || customer.manager) return;
    accounts.push(accountFrom(customerIds[i], customer.descriptiveName, customer.currencyCode));
  });
  return accounts.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
}

// ---------------------------------------------------------------------------
// Insights
// ---------------------------------------------------------------------------

// REST JSON encodes int64 fields (ids, cost_micros, impressions, clicks) as
// strings; doubles (conversions, conversions_value) as plain numbers.
type MetricsNode = {
  costMicros?: string;
  impressions?: string;
  clicks?: string;
  conversions?: number;
  conversionsValue?: number;
};

type CampaignRow = {
  campaign?: { id?: string; name?: string; status?: string; advertisingChannelType?: string };
  metrics?: MetricsNode;
};

type DailyRow = {
  segments?: { date?: string };
  metrics?: MetricsNode;
};

function parseMetrics(m: MetricsNode | undefined) {
  return {
    // cost_micros is in millionths of the account currency.
    spend: Number(m?.costMicros ?? 0) / 1_000_000,
    impressions: Number(m?.impressions ?? 0),
    clicks: Number(m?.clicks ?? 0),
    conversions: Number(m?.conversions ?? 0),
    conversionsValue: Number(m?.conversionsValue ?? 0),
  };
}

function normalizeStatus(status: string | undefined): CampaignStatus {
  switch (status) {
    case "ENABLED":
      return "ACTIVE";
    case "PAUSED":
      return "PAUSED";
    case "REMOVED":
      return "DELETED";
    default:
      return "OTHER";
  }
}

async function fetchAccountInsights(
  config: GoogleAdsConfig,
  account: GoogleAdsAccount,
  range: DateRange
): Promise<{ campaigns: GoogleCampaignInsight[]; daily: GoogleDailyMetrics[] }> {
  const during = `segments.date BETWEEN '${range.since}' AND '${range.until}'`;
  const metrics = "metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value";

  // `metrics.impressions > 0` keeps this in line with Meta's insights, which
  // only ever return campaigns that actually delivered in the period —
  // otherwise every paused/removed campaign in the account's history shows
  // up as an all-zero row.
  const [campaignRows, dailyRows] = await Promise.all([
    searchAll<CampaignRow>(
      config,
      account.customerId,
      `SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type, ${metrics} FROM campaign WHERE ${during} AND metrics.impressions > 0`
    ),
    searchAll<DailyRow>(config, account.customerId, `SELECT segments.date, ${metrics} FROM customer WHERE ${during}`),
  ]);

  const campaigns = campaignRows
    .filter((r) => r.campaign?.id)
    .map((r) => ({
      campaignId: r.campaign!.id!,
      campaignName: r.campaign!.name || "Campanha sem nome",
      accountId: account.id,
      accountName: account.name,
      channelType: r.campaign!.advertisingChannelType ?? null,
      status: normalizeStatus(r.campaign!.status),
      ...parseMetrics(r.metrics),
      searchImpressionShare: null,
      searchBudgetLostImpressionShare: null,
      searchRankLostImpressionShare: null,
    }));

  const daily = dailyRows
    .filter((r) => r.segments?.date)
    .map((r) => ({ accountId: account.id, date: r.segments!.date!, ...parseMetrics(r.metrics) }));

  return { campaigns, daily };
}

async function fetchAllAccounts(config: GoogleAdsConfig, accounts: GoogleAdsAccount[], range: DateRange) {
  const settled = await Promise.allSettled(accounts.map((a) => fetchAccountInsights(config, a, range)));
  const campaigns: GoogleCampaignInsight[] = [];
  const daily: GoogleDailyMetrics[] = [];
  const partialAccounts: { id: string; name: string }[] = [];
  settled.forEach((result, i) => {
    if (result.status === "fulfilled") {
      campaigns.push(...result.value.campaigns);
      daily.push(...result.value.daily);
    } else {
      console.error(`[google-ads] failed to load ${accounts[i].id}`, result.reason);
      partialAccounts.push({ id: accounts[i].id, name: accounts[i].name });
    }
  });
  return { campaigns, daily, partialAccounts };
}


// ---------------------------------------------------------------------------
// Breakdowns (current period only) — each its own query, and each allowed to
// fail on its own: a missing breakdown is an empty block, never a failed
// account (the campaign numbers above already came through).
// ---------------------------------------------------------------------------

const METRICS = "metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value";
const duringRange = (range: DateRange) => `segments.date BETWEEN '${range.since}' AND '${range.until}'`;

type SegmentsNode = {
  conversionActionName?: string;
  conversionActionCategory?: string;
  device?: string;
  geoTargetRegion?: string;
  dayOfWeek?: string;
  hour?: number | string;
};
type BreakdownRow = { campaign?: { id?: string }; segments?: SegmentsNode; metrics?: MetricsNode & ShareMetrics };
type ShareMetrics = { searchImpressionShare?: number; searchBudgetLostImpressionShare?: number; searchRankLostImpressionShare?: number };

/** Google reports shares as 0–1 (and "< 10%" as 0.0999): kept as %, null when absent. */
function share(value: number | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value * 10000) / 100 : null;
}

async function settledOrEmpty<T>(label: string, account: GoogleAdsAccount, work: Promise<T[]>): Promise<T[]> {
  try {
    return await work;
  } catch (err) {
    console.error(`[google-ads] ${label} unavailable for ${account.id}`, err);
    return [];
  }
}

type AccountBreakdowns = GoogleBreakdowns & {
  impressionShare: Map<string, { share: number | null; lostBudget: number | null; lostRank: number | null }>;
};

async function fetchAccountBreakdowns(config: GoogleAdsConfig, account: GoogleAdsAccount, range: DateRange): Promise<AccountBreakdowns> {
  const during = duringRange(range);
  const [actions, shares, devices, regions, hours] = await Promise.all([
    settledOrEmpty(
      "conversion actions",
      account,
      searchAll<BreakdownRow>(
        config,
        account.customerId,
        `SELECT campaign.id, segments.conversion_action_name, segments.conversion_action_category, metrics.conversions, metrics.conversions_value FROM campaign WHERE ${during} AND metrics.conversions > 0`
      )
    ),
    settledOrEmpty(
      "impression share",
      account,
      searchAll<BreakdownRow>(
        config,
        account.customerId,
        `SELECT campaign.id, metrics.search_impression_share, metrics.search_budget_lost_impression_share, metrics.search_rank_lost_impression_share FROM campaign WHERE ${during} AND campaign.advertising_channel_type = 'SEARCH' AND metrics.impressions > 0`
      )
    ),
    settledOrEmpty("devices", account, searchAll<BreakdownRow>(config, account.customerId, `SELECT campaign.id, segments.device, ${METRICS} FROM campaign WHERE ${during} AND metrics.impressions > 0`)),
    // Where people physically were (not just interested in), so each
    // impression counts once.
    settledOrEmpty(
      "regions",
      account,
      searchAll<BreakdownRow>(
        config,
        account.customerId,
        `SELECT campaign.id, segments.geo_target_region, ${METRICS} FROM geographic_view WHERE ${during} AND geographic_view.location_type = 'LOCATION_OF_PRESENCE'`
      )
    ),
    settledOrEmpty(
      "hours",
      account,
      searchAll<BreakdownRow>(config, account.customerId, `SELECT campaign.id, segments.day_of_week, segments.hour, ${METRICS} FROM campaign WHERE ${during} AND metrics.impressions > 0`)
    ),
  ]);

  const conversionActions: GoogleConversionActionRow[] = actions
    .filter((r) => r.campaign?.id && r.segments?.conversionActionName)
    .map((r) => ({
      accountId: account.id,
      campaignId: toGoogleAccountId(r.campaign!.id!),
      actionName: r.segments!.conversionActionName!,
      category: r.segments!.conversionActionCategory ?? null,
      conversions: Number(r.metrics?.conversions ?? 0),
      conversionsValue: Number(r.metrics?.conversionsValue ?? 0),
    }));
  const impressionShare = new Map(
    shares
      .filter((r) => r.campaign?.id)
      .map((r) => [
        r.campaign!.id!,
        { share: share(r.metrics?.searchImpressionShare), lostBudget: share(r.metrics?.searchBudgetLostImpressionShare), lostRank: share(r.metrics?.searchRankLostImpressionShare) },
      ])
  );
  return {
    conversionActions,
    impressionShare,
    devices: devices
      .filter((r) => r.campaign?.id && r.segments?.device)
      .map((r) => ({ accountId: account.id, campaignId: toGoogleAccountId(r.campaign!.id!), device: r.segments!.device!, ...parseMetrics(r.metrics) })),
    regions: regions
      .filter((r) => r.campaign?.id && r.segments?.geoTargetRegion)
      .map((r) => ({ accountId: account.id, campaignId: toGoogleAccountId(r.campaign!.id!), region: r.segments!.geoTargetRegion!, ...parseMetrics(r.metrics) })),
    ...splitDaysAndHours(account.id, hours),
  };
}

/** Google answers day × hour; the screens read day of week and hour of day separately, so each campaign's rows are summed into those two. */
function splitDaysAndHours(accountId: string, rows: BreakdownRow[]): { days: GoogleDayRow[]; hours: GoogleHourRow[] } {
  const days = new Map<string, GoogleDayRow>();
  const hours = new Map<string, GoogleHourRow>();
  const add = (target: GoogleSegmentMetrics, m: GoogleSegmentMetrics) => {
    target.spend += m.spend;
    target.impressions += m.impressions;
    target.clicks += m.clicks;
    target.conversions += m.conversions;
    target.conversionsValue += m.conversionsValue;
  };
  const zero = (): GoogleSegmentMetrics => ({ spend: 0, impressions: 0, clicks: 0, conversions: 0, conversionsValue: 0 });
  for (const r of rows) {
    if (!r.campaign?.id || !r.segments?.dayOfWeek || r.segments.hour === undefined) continue;
    const campaignId = toGoogleAccountId(r.campaign.id);
    const dayOfWeek = r.segments.dayOfWeek;
    const hour = Number(r.segments.hour);
    const m = parseMetrics(r.metrics);
    const dayKey = `${campaignId}|${dayOfWeek}`;
    const hourKey = `${campaignId}|${hour}`;
    if (!days.has(dayKey)) days.set(dayKey, { accountId, campaignId, dayOfWeek, ...zero() });
    if (!hours.has(hourKey)) hours.set(hourKey, { accountId, campaignId, hour, ...zero() });
    add(days.get(dayKey)!, m);
    add(hours.get(hourKey)!, m);
  }
  return { days: [...days.values()], hours: [...hours.values()] };
}

// Region names: geoTargetConstants never change, so a name read once is kept
// for the life of the instance.
const regionNames = new Map<string, string>();
const GEO_RESOURCE = /^geoTargetConstants\/\d+$/;

async function nameRegions(config: GoogleAdsConfig, customerId: string, rows: GoogleRegionRow[]): Promise<GoogleRegionRow[]> {
  const missing = [...new Set(rows.map((r) => r.region))].filter((r) => GEO_RESOURCE.test(r) && !regionNames.has(r));
  if (missing.length > 0) {
    try {
      const found = await searchAll<{ geoTargetConstant?: { resourceName?: string; name?: string } }>(
        config,
        customerId,
        `SELECT geo_target_constant.resource_name, geo_target_constant.name FROM geo_target_constant WHERE geo_target_constant.resource_name IN (${missing.map((r) => `'${r}'`).join(", ")})`
      );
      for (const f of found) if (f.geoTargetConstant?.resourceName && f.geoTargetConstant.name) regionNames.set(f.geoTargetConstant.resourceName, f.geoTargetConstant.name);
    } catch (err) {
      console.error("[google-ads] region names unavailable", err);
    }
  }
  return rows.map((r) => ({ ...r, region: regionNames.get(r.region) ?? "Região não identificada" }));
}

async function fetchBreakdowns(config: GoogleAdsConfig, accounts: GoogleAdsAccount[], range: DateRange) {
  const all = await Promise.all(accounts.map((a) => fetchAccountBreakdowns(config, a, range)));
  const regions = await nameRegions(config, config.loginCustomerId ?? accounts[0].customerId, all.flatMap((a) => a.regions));
  const impressionShare = new Map(all.flatMap((a) => [...a.impressionShare]));
  const breakdowns: GoogleBreakdowns = {
    conversionActions: all.flatMap((a) => a.conversionActions),
    devices: all.flatMap((a) => a.devices),
    regions,
    days: all.flatMap((a) => a.days),
    hours: all.flatMap((a) => a.hours),
  };
  return { breakdowns, impressionShare };
}

// ---------------------------------------------------------------------------
// Campaign detail and search insights — read on demand (opening a campaign,
// generating a report), never on every dashboard load: they're the costliest
// queries in operations.
// ---------------------------------------------------------------------------

type DetailRow = {
  campaign?: { id?: string; name?: string };
  adGroup?: { id?: string; name?: string; status?: string };
  adGroupCriterion?: { keyword?: { text?: string; matchType?: string }; qualityInfo?: { qualityScore?: number } };
  searchTermView?: { searchTerm?: string; status?: string };
  adGroupAd?: {
    status?: string;
    ad?: {
      id?: string;
      type?: string;
      finalUrls?: string[];
      responsiveSearchAd?: { headlines?: { text?: string }[]; descriptions?: { text?: string }[] };
    };
  };
  metrics?: MetricsNode;
};

const NUMERIC_ID = /^\d{1,20}$/;

/** The Google account behind a "gads_…" id, if this server can read it (under the manager account, or directly). */
async function reachableAccount(accountId: string): Promise<GoogleAdsAccount | null> {
  if (!isGoogleAccountId(accountId) || !NUMERIC_ID.test(customerIdFromAccountId(accountId))) return null;
  const accounts = await listGoogleAdsAccounts();
  return accounts.find((a) => a.id === accountId) ?? null;
}

function keywordRow(r: DetailRow): GoogleKeywordRow {
  return {
    campaignId: toGoogleAccountId(r.campaign?.id ?? ""),
    campaignName: r.campaign?.name ?? "",
    adGroupName: r.adGroup?.name ?? "",
    text: r.adGroupCriterion?.keyword?.text ?? "",
    matchType: r.adGroupCriterion?.keyword?.matchType ?? null,
    qualityScore: typeof r.adGroupCriterion?.qualityInfo?.qualityScore === "number" ? r.adGroupCriterion.qualityInfo.qualityScore : null,
    ...parseMetrics(r.metrics),
  };
}

function searchTermRow(r: DetailRow): GoogleSearchTermRow {
  return {
    campaignId: toGoogleAccountId(r.campaign?.id ?? ""),
    campaignName: r.campaign?.name ?? "",
    adGroupName: r.adGroup?.name ?? "",
    term: r.searchTermView?.searchTerm ?? "",
    status: r.searchTermView?.status ?? null,
    ...parseMetrics(r.metrics),
  };
}

const KEYWORD_FIELDS = `campaign.id, campaign.name, ad_group.name, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type, ad_group_criterion.quality_info.quality_score, ${METRICS}`;
const SEARCH_TERM_FIELDS = `campaign.id, campaign.name, ad_group.name, search_term_view.search_term, search_term_view.status, ${METRICS}`;

/** Grupos de anúncios, palavras-chave, termos de pesquisa e anúncios of one Google campaign. null = not a campaign this server can read. */
export async function getGoogleCampaignDetail(accountId: string, campaignId: string, range: DateRange): Promise<GoogleCampaignDetail | null> {
  const numericCampaign = isGoogleAccountId(campaignId) ? customerIdFromAccountId(campaignId) : "";
  if (!NUMERIC_ID.test(numericCampaign)) return null;
  const account = await reachableAccount(accountId);
  if (!account) return null;
  const config = getConfig();
  const where = `campaign.id = ${numericCampaign} AND ${duringRange(range)}`;

  const [adGroups, keywords, searchTerms, ads] = await Promise.allSettled([
    searchAll<DetailRow>(config, account.customerId, `SELECT ad_group.id, ad_group.name, ad_group.status, ${METRICS} FROM ad_group WHERE ${where} AND metrics.impressions > 0`),
    searchAll<DetailRow>(config, account.customerId, `SELECT ${KEYWORD_FIELDS} FROM keyword_view WHERE ${where} AND metrics.impressions > 0 ORDER BY metrics.cost_micros DESC LIMIT 200`),
    searchAll<DetailRow>(config, account.customerId, `SELECT ${SEARCH_TERM_FIELDS} FROM search_term_view WHERE ${where} AND metrics.impressions > 0 ORDER BY metrics.cost_micros DESC LIMIT 200`),
    searchAll<DetailRow>(
      config,
      account.customerId,
      `SELECT ad_group.name, ad_group_ad.status, ad_group_ad.ad.id, ad_group_ad.ad.type, ad_group_ad.ad.final_urls, ad_group_ad.ad.responsive_search_ad.headlines, ad_group_ad.ad.responsive_search_ad.descriptions, ${METRICS} FROM ad_group_ad WHERE ${where} AND metrics.impressions > 0 ORDER BY metrics.cost_micros DESC LIMIT 50`
    ),
  ]);

  const unavailable: GoogleCampaignDetail["unavailable"] = [];
  const rowsOf = (key: GoogleCampaignDetail["unavailable"][number], result: PromiseSettledResult<DetailRow[]>): DetailRow[] => {
    if (result.status === "fulfilled") return result.value;
    console.error(`[google-ads] campaign detail ${key} unavailable for ${campaignId}`, result.reason);
    unavailable.push(key);
    return [];
  };

  return {
    adGroups: rowsOf("adGroups", adGroups)
      .filter((r) => r.adGroup?.id)
      .map(
        (r): GoogleAdGroupRow => ({ adGroupId: r.adGroup!.id!, name: r.adGroup!.name || "Grupo sem nome", status: normalizeStatus(r.adGroup!.status), ...parseMetrics(r.metrics) })
      )
      .sort((a, b) => b.spend - a.spend),
    keywords: rowsOf("keywords", keywords).filter((r) => r.adGroupCriterion?.keyword?.text).map(keywordRow),
    searchTerms: rowsOf("searchTerms", searchTerms).filter((r) => r.searchTermView?.searchTerm).map(searchTermRow),
    ads: rowsOf("ads", ads)
      .filter((r) => r.adGroupAd?.ad?.id)
      .map(
        (r): GoogleAdRow => ({
          adId: r.adGroupAd!.ad!.id!,
          adGroupName: r.adGroup?.name ?? "",
          type: r.adGroupAd!.ad!.type ?? null,
          status: normalizeStatus(r.adGroupAd!.status),
          headlines: (r.adGroupAd!.ad!.responsiveSearchAd?.headlines ?? []).map((h) => h.text ?? "").filter(Boolean),
          descriptions: (r.adGroupAd!.ad!.responsiveSearchAd?.descriptions ?? []).map((d) => d.text ?? "").filter(Boolean),
          finalUrl: r.adGroupAd!.ad!.finalUrls?.[0] ?? null,
          ...parseMetrics(r.metrics),
        })
      ),
    unavailable,
  };
}

/** Palavras-chave e termos de pesquisa across several Google accounts (reports): the top 200 of each by investment, per account. Accounts that fail are left out. */
export async function getGoogleSearchInsights(
  accountIds: string[],
  range: DateRange
): Promise<{ keywords: GoogleKeywordRow[]; searchTerms: GoogleSearchTermRow[] }> {
  if (!isGoogleAdsConfigured()) return { keywords: [], searchTerms: [] };
  const config = getConfig();
  const wanted = new Set(accountIds);
  const accounts = (await listGoogleAdsAccounts()).filter((a) => wanted.has(a.id));
  const during = duringRange(range);
  const perAccount = await Promise.all(
    accounts.map(async (a) => ({
      keywords: await settledOrEmpty(
        "keywords",
        a,
        searchAll<DetailRow>(config, a.customerId, `SELECT ${KEYWORD_FIELDS} FROM keyword_view WHERE ${during} AND metrics.impressions > 0 ORDER BY metrics.cost_micros DESC LIMIT 200`)
      ),
      searchTerms: await settledOrEmpty(
        "search terms",
        a,
        searchAll<DetailRow>(config, a.customerId, `SELECT ${SEARCH_TERM_FIELDS} FROM search_term_view WHERE ${during} AND metrics.impressions > 0 ORDER BY metrics.cost_micros DESC LIMIT 200`)
      ),
    }))
  );
  return {
    keywords: perAccount.flatMap((a) => a.keywords.filter((r) => r.adGroupCriterion?.keyword?.text).map(keywordRow)),
    searchTerms: perAccount.flatMap((a) => a.searchTerms.filter((r) => r.searchTermView?.searchTerm).map(searchTermRow)),
  };
}

export async function getGoogleAdsDashboardData(
  period: Period,
  allowedAccountIds?: string[],
  options: { compare?: boolean } = {}
): Promise<GoogleAdsDashboardData> {
  const resolvedRange = resolvePeriodRange(period);
  const empty: GoogleAdsDashboardData = {
    configured: false,
    period,
    resolvedRange,
    accounts: [],
    campaigns: [],
    daily: [],
    comparison: null,
    partialAccounts: [],
    generatedAt: new Date().toISOString(),
    breakdowns: { conversionActions: [], devices: [], regions: [], days: [], hours: [] },
  };
  if (!isGoogleAdsConfigured()) return empty;

  const config = getConfig();
  let accounts = await listGoogleAdsAccounts();
  if (allowedAccountIds) {
    const allowed = new Set(allowedAccountIds);
    accounts = accounts.filter((a) => allowed.has(a.id));
  }
  if (accounts.length === 0) return { ...empty, configured: true };

  const [current, extra] = await Promise.all([
    fetchAllAccounts(config, accounts, resolvedRange),
    fetchBreakdowns(config, accounts, resolvedRange),
  ]);
  const campaigns = current.campaigns.map((c) => {
    const is = extra.impressionShare.get(c.campaignId);
    return is ? { ...c, searchImpressionShare: is.share, searchBudgetLostImpressionShare: is.lostBudget, searchRankLostImpressionShare: is.lostRank } : c;
  });

  let comparison: GoogleAdsDashboardData["comparison"] = null;
  if (options.compare) {
    const prevRange = previousEquivalentRange(resolvedRange);
    const prev = await fetchAllAccounts(config, accounts, prevRange);
    comparison = { period: prevRange, campaigns: prev.campaigns, daily: prev.daily };
  }

  return {
    configured: true,
    period,
    resolvedRange,
    accounts,
    campaigns,
    daily: current.daily,
    comparison,
    partialAccounts: current.partialAccounts,
    generatedAt: new Date().toISOString(),
    breakdowns: extra.breakdowns,
  };
}
