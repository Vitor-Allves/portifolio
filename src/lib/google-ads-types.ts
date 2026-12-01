// Types and constants shared between the server-only Google Ads client
// (src/lib/google-ads.ts) and client components — nothing here touches
// process.env or performs a fetch, so it's safe to import from either side.

import type { CampaignStatus, DateRange, Period } from "./meta-ads-types";

// Google Ads customer ids are stored in the same account_ids arrays (client
// access, staff users) as Meta's "act_…" ids, so a client can be granted
// accounts on both platforms from one place. The prefix keeps the two id
// spaces from ever colliding and lets each platform's fetcher pick out only
// its own ids — Meta's getDashboardData already ignores anything it doesn't
// recognize as one of its own accounts.
export const GOOGLE_ACCOUNT_PREFIX = "gads_";

export function isGoogleAccountId(id: string): boolean {
  return id.startsWith(GOOGLE_ACCOUNT_PREFIX);
}

export function toGoogleAccountId(customerId: string): string {
  return `${GOOGLE_ACCOUNT_PREFIX}${customerId}`;
}

export function customerIdFromAccountId(accountId: string): string {
  return accountId.slice(GOOGLE_ACCOUNT_PREFIX.length);
}

export type GoogleAdsAccount = {
  id: string; // "gads_1234567890"
  customerId: string; // "1234567890" — no dashes, as the API expects it
  name: string;
  currencyCode: string | null;
};

export type GoogleCampaignInsight = {
  campaignId: string;
  campaignName: string;
  accountId: string;
  accountName: string;
  // Google's advertising_channel_type: SEARCH, PERFORMANCE_MAX, DISPLAY, VIDEO, …
  channelType: string | null;
  status: CampaignStatus;
  spend: number;
  impressions: number;
  clicks: number;
  // metrics.conversions — the account's own "primary" conversion actions as
  // configured in Google Ads. Fractional under data-driven attribution, and
  // a real 0 (never null) when nothing converted: unlike Meta's
  // conversations, Google always reports this field.
  conversions: number;
  conversionsValue: number;
  // Search campaigns only (null elsewhere), as % (0–100): the share of the
  // auctions it could have entered that it won, and what it lost to budget
  // and to ad rank. Google reports "< 10%" as 9.99.
  searchImpressionShare: number | null;
  searchBudgetLostImpressionShare: number | null;
  searchRankLostImpressionShare: number | null;
};

export type GoogleDailyMetrics = {
  accountId: string;
  date: string;
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
  conversionsValue: number;
};

export type GoogleAdsDashboardData = {
  // false when the GOOGLE_ADS_* env vars aren't set — every other field is
  // then empty, so the UI can show a setup notice instead of an error.
  configured: boolean;
  period: Period;
  resolvedRange: DateRange;
  accounts: GoogleAdsAccount[];
  campaigns: GoogleCampaignInsight[];
  // Google omits days with no delivery at all — callers plotting a series
  // must fill missing dates with zeros themselves.
  daily: GoogleDailyMetrics[];
  comparison: { period: DateRange; campaigns: GoogleCampaignInsight[]; daily: GoogleDailyMetrics[] } | null;
  partialAccounts: { id: string; name: string }[];
  generatedAt: string;
  // The current period only (never the comparison one).
  breakdowns: GoogleBreakdowns;
};

// ---------------------------------------------------------------------------
// Breakdowns read along with the campaigns (Visão geral, reports) and the
// campaign detail read on demand (Campanhas → a Google campaign).
// ---------------------------------------------------------------------------

export type GoogleSegmentMetrics = { spend: number; impressions: number; clicks: number; conversions: number; conversionsValue: number };

export type GoogleConversionActionRow = {
  accountId: string;
  campaignId: string; // "gads_…", as in the shared dataset
  actionName: string;
  category: string | null;
  conversions: number;
  conversionsValue: number;
};
// Per campaign ("gads_<id>", like CampaignInsight.campaignId), so the same
// campaign/objective/status filters that narrow the campaigns narrow these.
export type GoogleDeviceRow = GoogleSegmentMetrics & { accountId: string; campaignId: string; device: string };
export type GoogleRegionRow = GoogleSegmentMetrics & { accountId: string; campaignId: string; region: string };
// Day of week and hour of day are kept apart (what the screens show), never
// as a day × hour grid: 7 + 24 rows per campaign instead of up to 168.
export type GoogleDayRow = GoogleSegmentMetrics & { accountId: string; campaignId: string; dayOfWeek: string };
export type GoogleHourRow = GoogleSegmentMetrics & { accountId: string; campaignId: string; hour: number };

export type GoogleBreakdowns = {
  conversionActions: GoogleConversionActionRow[];
  devices: GoogleDeviceRow[];
  regions: GoogleRegionRow[];
  days: GoogleDayRow[];
  hours: GoogleHourRow[];
};

export const EMPTY_GOOGLE_BREAKDOWNS: GoogleBreakdowns = { conversionActions: [], devices: [], regions: [], days: [], hours: [] };

export type GoogleAdGroupRow = GoogleSegmentMetrics & { adGroupId: string; name: string; status: CampaignStatus };
export type GoogleKeywordRow = GoogleSegmentMetrics & {
  campaignId: string;
  campaignName: string;
  adGroupName: string;
  text: string;
  matchType: string | null;
  qualityScore: number | null;
};
export type GoogleSearchTermRow = GoogleSegmentMetrics & { campaignId: string; campaignName: string; adGroupName: string; term: string; status: string | null };
export type GoogleAdRow = GoogleSegmentMetrics & {
  adId: string;
  adGroupName: string;
  type: string | null;
  status: CampaignStatus;
  headlines: string[];
  descriptions: string[];
  finalUrl: string | null;
};

export type GoogleCampaignDetail = {
  adGroups: GoogleAdGroupRow[];
  keywords: GoogleKeywordRow[];
  searchTerms: GoogleSearchTermRow[];
  ads: GoogleAdRow[];
  // Sections Google couldn't answer this time (the others still come).
  unavailable: ("adGroups" | "keywords" | "searchTerms" | "ads")[];
};

export const GOOGLE_DEVICE_LABEL: Record<string, string> = {
  MOBILE: "Celular",
  DESKTOP: "Computador",
  TABLET: "Tablet",
  CONNECTED_TV: "TV conectada",
  OTHER: "Outros",
};

export const GOOGLE_DAY_LABEL: Record<string, string> = {
  MONDAY: "Segunda",
  TUESDAY: "Terça",
  WEDNESDAY: "Quarta",
  THURSDAY: "Quinta",
  FRIDAY: "Sexta",
  SATURDAY: "Sábado",
  SUNDAY: "Domingo",
};
export const GOOGLE_DAY_ORDER = ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"];

export const GOOGLE_MATCH_TYPE_LABEL: Record<string, string> = { EXACT: "Exata", PHRASE: "Frase", BROAD: "Ampla" };

export const GOOGLE_SEARCH_TERM_STATUS_LABEL: Record<string, string> = {
  ADDED: "Já é palavra-chave",
  EXCLUDED: "Negativado",
  ADDED_EXCLUDED: "Palavra-chave e negativado",
  NONE: "—",
};

// Google's conversion_action_category values most accounts use.
export const GOOGLE_CONVERSION_CATEGORY_LABEL: Record<string, string> = {
  SUBMIT_LEAD_FORM: "Formulário",
  PHONE_CALL_LEAD: "Ligação",
  CONTACT: "Contato",
  PURCHASE: "Compra",
  SIGNUP: "Cadastro",
  BOOK_APPOINTMENT: "Agendamento",
  REQUEST_QUOTE: "Pedido de orçamento",
  GET_DIRECTIONS: "Como chegar",
  OUTBOUND_CLICK: "Clique para o site/WhatsApp",
  PAGE_VIEW: "Visualização de página",
  ADD_TO_CART: "Adicionar ao carrinho",
  BEGIN_CHECKOUT: "Início de compra",
  QUALIFIED_LEAD: "Lead qualificado",
  CONVERTED_LEAD: "Lead convertido",
  STORE_VISIT: "Visita à loja",
  ENGAGEMENT: "Engajamento",
  DEFAULT: "Outra",
};

export const GOOGLE_CHANNEL_LABEL: Record<string, string> = {
  SEARCH: "Pesquisa",
  DISPLAY: "Display",
  SHOPPING: "Shopping",
  VIDEO: "Vídeo (YouTube)",
  PERFORMANCE_MAX: "Performance Max",
  DEMAND_GEN: "Demand Gen",
  MULTI_CHANNEL: "App",
  LOCAL: "Local",
  SMART: "Inteligente",
  HOTEL: "Hotel",
  LOCAL_SERVICES: "Serviços locais",
  TRAVEL: "Viagens",
};
