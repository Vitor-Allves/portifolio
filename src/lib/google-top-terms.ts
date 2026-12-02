// "O que mais trouxe contatos no Google": the search terms and keywords with
// the most conversions (then clicks) among the campaigns on screen. Pure —
// fed by getGoogleSearchInsights (the 200 with the most spend per account and
// list, the same read the PDF and the planilha use), so the Visão geral adds
// no query of its own.

import type { GoogleKeywordRow, GoogleSearchTermRow } from "./google-ads-types";

export type GoogleTopTerm = {
  text: string;
  campaignName: string;
  /** Keywords: match type; search terms: Google's status (ADDED, EXCLUDED, ...). */
  detail: string | null;
  conversions: number;
  clicks: number;
  impressions: number;
  spend: number;
};

export type GoogleTopTerms = {
  searchTerms: GoogleTopTerm[];
  keywords: GoogleTopTerm[];
  /** false = nothing converted in the period: the lists are the most clicked instead. */
  ranksByConversions: boolean;
};

export const TOP_TERMS_LIMIT = 10;

function rank(rows: GoogleTopTerm[], limit: number): GoogleTopTerm[] {
  // The same text can come from several ad groups/campaigns: one line each text.
  const byText = new Map<string, GoogleTopTerm>();
  for (const r of rows) {
    const key = r.text.trim().toLowerCase();
    const prev = byText.get(key);
    if (!prev) {
      byText.set(key, { ...r });
      continue;
    }
    prev.conversions += r.conversions;
    prev.clicks += r.clicks;
    prev.impressions += r.impressions;
    prev.spend += r.spend;
    if (prev.campaignName !== r.campaignName) prev.campaignName = "Várias campanhas";
    if (prev.detail !== r.detail) prev.detail = null;
  }
  return [...byText.values()]
    .filter((r) => r.conversions > 0 || r.clicks > 0)
    .sort((a, b) => b.conversions - a.conversions || b.clicks - a.clicks)
    .slice(0, limit);
}

export function topGoogleTerms(
  insights: { keywords: GoogleKeywordRow[]; searchTerms: GoogleSearchTermRow[] },
  campaignIds: Set<string> | null,
  limit = TOP_TERMS_LIMIT
): GoogleTopTerms {
  const inView = <T extends { campaignId: string }>(rows: T[]) => (campaignIds ? rows.filter((r) => campaignIds.has(r.campaignId)) : rows);
  const searchTerms = rank(
    inView(insights.searchTerms)
      // A term already excluded (negativado) isn't one to invest in.
      .filter((t) => t.status !== "EXCLUDED")
      .map((t) => ({ text: t.term, campaignName: t.campaignName, detail: t.status, conversions: t.conversions, clicks: t.clicks, impressions: t.impressions, spend: t.spend })),
    limit
  );
  const keywords = rank(
    inView(insights.keywords).map((k) => ({
      text: k.text,
      campaignName: k.campaignName,
      detail: k.matchType,
      conversions: k.conversions,
      clicks: k.clicks,
      impressions: k.impressions,
      spend: k.spend,
    })),
    limit
  );
  return { searchTerms, keywords, ranksByConversions: [...searchTerms, ...keywords].some((r) => r.conversions > 0) };
}
