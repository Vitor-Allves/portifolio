import { NextRequest, NextResponse } from "next/server";
import { isValidDateRange, MAX_CUSTOM_RANGE_DAYS } from "@/lib/meta-ads-types";
import { getGoogleSearchInsights, GoogleAdsApiError } from "@/lib/google-ads";
import { isGoogleAccountId } from "@/lib/google-ads-types";
import { topGoogleTerms } from "@/lib/google-top-terms";
import { sessionScopeFromRequest, hasDataAccess } from "@/lib/auth-context";
import { resolveAllowedAccountIds } from "@/lib/session-scope";

export const runtime = "nodejs";
export const maxDuration = 60;

// Visão geral's "O que mais trouxe contatos no Google": the top search terms
// and keywords by conversions for the Google accounts and campaigns on
// screen. Only accounts this session may see are read; campaign ids only
// narrow the answer (they never reach a query). Google is asked through
// getGoogleSearchInsights — the same read, reused for 15 minutes, as the PDF.
const CAMPAIGN_ID = /^gads_\d{1,20}$/;
const MAX_IDS = 500;

export async function GET(req: NextRequest) {
  const scope = await sessionScopeFromRequest(req);
  if (!hasDataAccess(scope)) {
    return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  }
  const params = req.nextUrl.searchParams;
  const since = params.get("since") ?? "";
  const until = params.get("until") ?? "";
  if (!isValidDateRange({ since, until })) {
    return NextResponse.json(
      { error: `Período inválido. Use datas no formato AAAA-MM-DD, com início antes do fim e no máximo ${MAX_CUSTOM_RANGE_DAYS} dias de intervalo.` },
      { status: 400 }
    );
  }
  const list = (name: string) =>
    (params.get(name) ?? "")
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean)
      .slice(0, MAX_IDS);
  const allowed = resolveAllowedAccountIds(scope);
  const accountIds = list("accounts").filter((id) => isGoogleAccountId(id) && (allowed === null || allowed.includes(id)));
  const campaignParam = list("campaigns");
  if (campaignParam.some((id) => !CAMPAIGN_ID.test(id))) {
    return NextResponse.json({ error: "Campanha inválida." }, { status: 400 });
  }
  if (accountIds.length === 0) {
    return NextResponse.json({ topTerms: { searchTerms: [], keywords: [], ranksByConversions: false } });
  }

  try {
    const insights = await getGoogleSearchInsights(accountIds, { since, until });
    const topTerms = topGoogleTerms(insights, campaignParam.length > 0 ? new Set(campaignParam) : null);
    return NextResponse.json({ topTerms });
  } catch (err) {
    console.error("[api/google-ads/top-terms]", err);
    const detail = scope.kind === "staff" && err instanceof GoogleAdsApiError ? ` (${err.message})` : "";
    return NextResponse.json({ error: `Não foi possível carregar as pesquisas do Google Ads agora.${detail}` }, { status: err instanceof GoogleAdsApiError ? 502 : 500 });
  }
}
