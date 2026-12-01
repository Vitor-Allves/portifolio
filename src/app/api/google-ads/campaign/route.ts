import { NextRequest, NextResponse } from "next/server";
import { isValidDateRange, MAX_CUSTOM_RANGE_DAYS } from "@/lib/meta-ads-types";
import { getGoogleCampaignDetail, GoogleAdsApiError } from "@/lib/google-ads";
import { sessionScopeFromRequest, hasDataAccess } from "@/lib/auth-context";
import { resolveAllowedAccountIds } from "@/lib/session-scope";

export const runtime = "nodejs";
export const maxDuration = 60;

// One Google Ads campaign's detail — grupos de anúncios, palavras-chave,
// termos de pesquisa, anúncios — read only when someone opens that campaign
// in Campanhas (the costliest queries in Google's daily operations). The
// campaign's account must be one this session may see (the same account_ids
// list as everything else); ids are validated before any query is built.
export async function GET(req: NextRequest) {
  const scope = await sessionScopeFromRequest(req);
  if (!hasDataAccess(scope)) {
    return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  }
  const accountId = req.nextUrl.searchParams.get("account") ?? "";
  const campaignId = req.nextUrl.searchParams.get("campaign") ?? "";
  const since = req.nextUrl.searchParams.get("since") ?? "";
  const until = req.nextUrl.searchParams.get("until") ?? "";
  if (!isValidDateRange({ since, until })) {
    return NextResponse.json(
      { error: `Período inválido. Use datas no formato AAAA-MM-DD, com início antes do fim e no máximo ${MAX_CUSTOM_RANGE_DAYS} dias de intervalo.` },
      { status: 400 }
    );
  }
  const allowed = resolveAllowedAccountIds(scope);
  if (allowed !== null && !allowed.includes(accountId)) {
    return NextResponse.json({ error: "Campanha não encontrada." }, { status: 404 });
  }

  try {
    const detail = await getGoogleCampaignDetail(accountId, campaignId, { since, until });
    if (!detail) return NextResponse.json({ error: "Campanha não encontrada." }, { status: 404 });
    return NextResponse.json({ detail });
  } catch (err) {
    console.error("[api/google-ads/campaign]", err);
    const detail = scope.kind === "staff" && err instanceof GoogleAdsApiError ? ` (${err.message})` : "";
    return NextResponse.json({ error: `Não foi possível carregar o detalhe da campanha agora.${detail}` }, { status: err instanceof GoogleAdsApiError ? 502 : 500 });
  }
}
