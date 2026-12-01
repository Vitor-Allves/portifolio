import { NextRequest, NextResponse } from "next/server";
import {
  isValidDatePreset,
  isValidDateRange,
  MAX_CUSTOM_RANGE_DAYS,
  MetaApiError,
  type Period,
} from "@/lib/meta-ads";
import { sessionScopeFromRequest, hasDataAccess } from "@/lib/auth-context";
import { resolveAllowedAccountIds } from "@/lib/session-scope";
import { getAdsDashboardData } from "@/lib/ads-data";

export const runtime = "nodejs";
// See the same comment on src/app/analise/page.tsx — this route runs the
// identical multi-account Meta fetch on every period/filter change and was
// hitting the platform's default 10s function budget as 504s in production.
export const maxDuration = 60;

function resolvePeriod(req: NextRequest): Period | { error: string } {
  const since = req.nextUrl.searchParams.get("since");
  const until = req.nextUrl.searchParams.get("until");

  if (since || until) {
    if (!since || !until || !isValidDateRange({ since, until })) {
      return {
        error: `Período inválido. Use datas no formato AAAA-MM-DD, com início antes do fim e no máximo ${MAX_CUSTOM_RANGE_DAYS} dias de intervalo.`,
      };
    }
    return { kind: "custom", range: { since, until } };
  }

  const datePresetParam = req.nextUrl.searchParams.get("date_preset") ?? "last_30d";
  if (!isValidDatePreset(datePresetParam)) {
    return { error: "Período inválido." };
  }
  return { kind: "preset", preset: datePresetParam };
}

export async function GET(req: NextRequest) {
  const period = resolvePeriod(req);
  if ("error" in period) {
    return NextResponse.json({ error: period.error }, { status: 400 });
  }
  const compare = req.nextUrl.searchParams.get("compare") === "1";

  // The Edge middleware only checked that a plausible session cookie
  // exists — this is the authoritative, DB-backed check that decides both
  // whether this request may proceed at all and which accounts it may see.
  const scope = await sessionScopeFromRequest(req);
  if (!hasDataAccess(scope)) {
    return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  }
  const allowedAccountIds = resolveAllowedAccountIds(scope) ?? undefined;

  try {
    // Meta + Google together (ads-data.ts) — the route keeps its old path,
    // which the dashboard and its saved state already point at.
    const data = await getAdsDashboardData(period, allowedAccountIds, { compare });
    return NextResponse.json(data);
  } catch (err) {
    console.error("[api/meta-ads/campaigns]", err);
    const status = err instanceof MetaApiError ? 502 : 500;
    return NextResponse.json(
      { error: "Não foi possível carregar os dados de campanhas da Meta agora." },
      { status }
    );
  }
}
