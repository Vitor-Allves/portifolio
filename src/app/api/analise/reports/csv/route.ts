import { NextRequest, NextResponse } from "next/server";
import { MetaApiError } from "@/lib/meta-ads";
import { sessionScopeFromRequest, hasDataAccess } from "@/lib/auth-context";
import { isFullAdmin } from "@/lib/session-scope";
import { sanitizeReportFilters } from "@/lib/report-templates-types";
import { resolveRecipient, isRecipientError, buildAllowedColumns, applyHiddenFilters, fetchFilteredReportData } from "@/lib/report-data";
import { resolveReportClients } from "@/lib/client-access";
import { objectiveLabel, statusLabel, ctaLabel, qualityRankingLabel } from "@/lib/campaign-labels";
import { formatCurrencyBRL, formatDecimalCount, formatInteger, formatPercent } from "@/lib/format";
import { ctr, cpc, cpm, costPerConversation, costPerFormOfRow, costPerGoogleConversion, formsOfRow, googleRoas, roas, sumTotals, type Totals } from "@/lib/metrics";
import { PLATFORM_LABEL, platformOfAccount } from "@/lib/ad-platforms";
import { rowsToCsv } from "@/lib/csv";
import { getGoogleSearchInsights } from "@/lib/google-ads";
import { OBJECTIVE_GROUP_INFO, groupResult, objectiveGroupOf, resultPhrase } from "@/lib/objective-groups";
import { GOOGLE_MATCH_TYPE_LABEL, GOOGLE_SEARCH_TERM_STATUS_LABEL, type GoogleSegmentMetrics } from "@/lib/google-ads-types";
import type { AdInsight, AdSetInsight, CampaignInsight } from "@/lib/meta-ads-types";
import type { AllowedColumns } from "@/lib/pdf-report-core";
import { isActionAllowed, resolveReportSettings, type CampaignColumnId, type ReportSettingsRoleKind } from "@/lib/client-permissions";
import { writeAudit } from "@/lib/audit-log";

export const runtime = "nodejs";
// See the same comment on src/app/analise/page.tsx — this route fetches the
// same multi-account Meta data as the dashboard/PDF export.
export const maxDuration = 60;

// ---------------------------------------------------------------------------
// Same permission model as /api/analise/reports/pdf: the dataset is fetched
// and filtered server-side, and every column below is included or skipped
// based on allowedColumns (resolved from the SAME session/recipient
// permissions the PDF route uses, via report-data.ts) — never a client-
// supplied column list. The response is the finished CSV text; the
// underlying JSON dataset never round-trips through the browser.
// ---------------------------------------------------------------------------

type RequestBody = {
  kind?: unknown;
  filters?: unknown;
  recipientClientId?: unknown;
};

function isAllowed(allowed: AllowedColumns, id: CampaignColumnId): boolean {
  return allowed.has(id);
}

function roleKindFor(scope: { kind: "staff" | "client"; role?: string }): ReportSettingsRoleKind {
  if (scope.kind === "client") return "client";
  return (scope.role as ReportSettingsRoleKind) ?? "analista";
}

function metricCell(id: CampaignColumnId, totals: Totals): string | null {
  switch (id) {
    case "googleConversions":
      return totals.googleConversions == null ? "—" : formatDecimalCount(totals.googleConversions);
    case "costPerGoogleConversion": {
      const v = totals.googleConversions == null ? null : costPerGoogleConversion(totals);
      return v === null ? "—" : formatCurrencyBRL(v);
    }
    case "googleConversionsValue":
      return totals.googleConversionsValue ? formatCurrencyBRL(totals.googleConversionsValue) : "—";
    case "googleRoas": {
      const v = googleRoas(totals);
      return v === null ? "—" : `${v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}x`;
    }
    case "spend":
      return formatCurrencyBRL(totals.spend);
    case "impressions":
      return formatInteger(totals.impressions);
    case "clicks":
      return formatInteger(totals.clicks);
    case "linkClicks":
      return formatInteger(totals.linkClicks);
    case "conversations":
      return totals.conversations === null ? "Não disponível" : formatInteger(totals.conversations);
    case "costPerConversation": {
      const v = costPerConversation(totals);
      return v === null ? "—" : formatCurrencyBRL(v);
    }
    case "forms": {
      const v = formsOfRow(totals);
      return v === null ? "Não disponível" : formatInteger(v);
    }
    case "costPerForm": {
      const v = costPerFormOfRow(totals);
      return v === null ? "—" : formatCurrencyBRL(v);
    }
    case "ctr": {
      const v = ctr(totals);
      return v === null ? "—" : formatPercent(v);
    }
    case "cpc": {
      const v = cpc(totals);
      return v === null ? "—" : formatCurrencyBRL(v);
    }
    case "cpm": {
      const v = cpm(totals);
      return v === null ? "—" : formatCurrencyBRL(v);
    }
    case "reach":
      return formatInteger(totals.reach);
    case "purchases":
      return totals.purchases === null ? "Não disponível" : formatInteger(totals.purchases);
    case "purchaseValue":
      return totals.purchaseValue === null ? "Não disponível" : formatCurrencyBRL(totals.purchaseValue);
    case "roas": {
      const v = roas(totals);
      return v === null ? "—" : `${v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}x`;
    }
    case "leads":
      return totals.leads === null ? "Não disponível" : formatInteger(totals.leads);
    case "addToCart":
      return totals.addToCart === null ? "Não disponível" : formatInteger(totals.addToCart);
    case "completeRegistrations":
      return totals.completeRegistrations === null ? "Não disponível" : formatInteger(totals.completeRegistrations);
    case "postEngagement":
      return totals.postEngagement === null ? "Não disponível" : formatInteger(totals.postEngagement);
    case "videoViews":
      return totals.videoViews === null ? "Não disponível" : formatInteger(totals.videoViews);
    case "videoCompletions":
      return totals.videoCompletions === null ? "Não disponível" : formatInteger(totals.videoCompletions);
    case "outboundClicks":
      return totals.outboundClicks === null ? "Não disponível" : formatInteger(totals.outboundClicks);
    case "uniqueClicks":
      return totals.uniqueClicks === null ? "Não disponível" : formatInteger(totals.uniqueClicks);
    case "estimatedAdRecallers":
      return totals.estimatedAdRecallers === null ? "Não disponível" : formatInteger(totals.estimatedAdRecallers);
    default:
      return null;
  }
}

const METRIC_COLUMN_LABELS: Partial<Record<CampaignColumnId, string>> = {
  spend: "Investimento",
  impressions: "Impressões",
  clicks: "Cliques (todos)",
  linkClicks: "Cliques no link",
  conversations: "Conversa iniciada",
  costPerConversation: "Custo por conversa iniciada",
  forms: "Formulários preenchidos",
  costPerForm: "Custo por formulário",
  ctr: "CTR",
  cpc: "CPC",
  cpm: "CPM",
  purchases: "Compras (Pixel/CAPI)",
  purchaseValue: "Valor de compra (Pixel/CAPI)",
  roas: "ROAS (Pixel/CAPI)",
  leads: "Leads (Pixel/CAPI)",
  addToCart: "Adicionar ao carrinho (Pixel/CAPI)",
  completeRegistrations: "Cadastro completo (Pixel/CAPI)",
  postEngagement: "Engajamento com a publicação",
  videoViews: "Visualizações de vídeo",
  videoCompletions: "Vídeo assistido até o fim",
  outboundClicks: "Cliques para fora da plataforma",
  uniqueClicks: "Cliques únicos",
  estimatedAdRecallers: "Pessoas que lembrarão do anúncio",
  googleConversions: "Conversões (Google)",
  costPerGoogleConversion: "Custo por conversão (Google)",
  googleConversionsValue: "Valor de conversão (Google)",
  googleRoas: "ROAS (Google)",
  searchImpressionShare: "Parcela de impressões (Google, Pesquisa)",
  searchBudgetLostImpressionShare: "Parcela perdida por orçamento (Google)",
  searchRankLostImpressionShare: "Parcela perdida por classificação (Google)",
};

// Meta + Google (ad-platforms.ts): Meta rows first, then Google's — same
// order as the PDF — with the platform named on every row. Google's own
// result columns appear only when a Google row is in the export, and a
// Meta-only metric reads "—" on a Google row, never a zero.
const GOOGLE_METRIC_IDS: CampaignColumnId[] = ["googleConversions", "costPerGoogleConversion"];
// Only when some Google account registers a value for its conversions.
const GOOGLE_VALUE_IDS: CampaignColumnId[] = ["googleConversionsValue", "googleRoas"];
// Per campaign only (a share doesn't add up into an account total); Search campaigns only.
const GOOGLE_SHARE_IDS = ["searchImpressionShare", "searchBudgetLostImpressionShare", "searchRankLostImpressionShare"] as const;
function googleMetricIds(rows: CampaignInsight[], allowed: AllowedColumns): CampaignColumnId[] {
  const google = rows.filter((c) => isGoogleRow(c.accountId));
  if (google.length === 0) return [];
  const hasValue = google.some((c) => (c.googleConversionsValue ?? 0) > 0);
  return [...GOOGLE_METRIC_IDS, ...(hasValue ? GOOGLE_VALUE_IDS : [])].filter((id) => isAllowed(allowed, id));
}
function shareCell(v: number | null | undefined): string {
  return v === null || v === undefined ? "—" : formatPercent(v);
}
const META_ONLY_IDS = new Set<CampaignColumnId>(["reach", "linkClicks", "conversations", "costPerConversation", "forms", "costPerForm", "purchases", "purchaseValue", "roas", "leads", "addToCart", "completeRegistrations", "postEngagement", "videoViews", "videoCompletions", "outboundClicks", "uniqueClicks", "estimatedAdRecallers"]);
const isGoogleRow = (accountId: string) => platformOfAccount(accountId) === "google";
function metaFirst<T extends { accountId: string }>(rows: T[]): T[] {
  return [...rows.filter((r) => !isGoogleRow(r.accountId)), ...rows.filter((r) => isGoogleRow(r.accountId))];
}
// Row-level campaign export includes reach per-row (each campaign's own,
// individually-scoped number). The account-summary export deliberately
// omits reach entirely — see buildAccountSummaryCsv for why.
const EXTRA_CONVERSION_IDS: CampaignColumnId[] = ["purchases", "purchaseValue", "roas", "leads", "addToCart", "completeRegistrations"];
// videoAvgWatchTimeSeconds and estimatedAdRecallRate are deliberately
// excluded here — see Totals in metrics.ts: both are an average/percentage,
// never safe to sum into a "resumo por conta" total, and this CSV
// architecture has no per-row-only column path that bypasses Totals.
const EXTRA_ENGAGEMENT_IDS: CampaignColumnId[] = ["postEngagement", "videoViews", "videoCompletions", "outboundClicks", "uniqueClicks", "estimatedAdRecallers"];
const CAMPAIGN_METRIC_IDS: CampaignColumnId[] = ["spend", "impressions", "clicks", "linkClicks", "conversations", "costPerConversation", "forms", "costPerForm", "ctr", "cpc", "cpm", "reach", ...EXTRA_CONVERSION_IDS, ...EXTRA_ENGAGEMENT_IDS];
const ACCOUNT_SUMMARY_METRIC_IDS: CampaignColumnId[] = ["spend", "impressions", "clicks", "linkClicks", "conversations", "costPerConversation", "forms", "costPerForm", "ctr", "cpc", "cpm", ...EXTRA_CONVERSION_IDS, ...EXTRA_ENGAGEMENT_IDS];

// Ids whose Totals field is null purely when the account/objective never
// reports that feature at all (Pixel/CAPI not configured, non-messaging
// objective, ...) — as opposed to costPerConversation/ctr/cpc/cpm/roas,
// which can just as legitimately be null from a real zero denominator for
// this specific filter/period. Only these are eligible to have their whole
// column dropped when every row is empty; a derived ratio always keeps its
// column, showing "—" per row like everywhere else in the app.
const STRUCTURAL_NULLABLE_IDS: CampaignColumnId[] = [
  "conversations",
  "forms",
  "purchases",
  "purchaseValue",
  "leads",
  "addToCart",
  "completeRegistrations",
  "postEngagement",
  "videoViews",
  "videoCompletions",
  "outboundClicks",
  "uniqueClicks",
  "estimatedAdRecallers",
];

function structuralRawValue(id: CampaignColumnId, totals: Totals): number | null | undefined {
  switch (id) {
    case "conversations":
      return totals.conversations;
    case "forms":
      return formsOfRow(totals);
    case "purchases":
      return totals.purchases;
    case "purchaseValue":
      return totals.purchaseValue;
    case "leads":
      return totals.leads;
    case "addToCart":
      return totals.addToCart;
    case "completeRegistrations":
      return totals.completeRegistrations;
    case "postEngagement":
      return totals.postEngagement;
    case "videoViews":
      return totals.videoViews;
    case "videoCompletions":
      return totals.videoCompletions;
    case "outboundClicks":
      return totals.outboundClicks;
    case "uniqueClicks":
      return totals.uniqueClicks;
    case "estimatedAdRecallers":
      return totals.estimatedAdRecallers;
    default:
      return undefined;
  }
}

/** A structurally-nullable column is dropped from the export entirely when every row has nothing to report for it — never left in as a column of "Não disponível" cells. Every other column (core metrics, derived ratios) is always kept. */
function isColumnPopulated(id: CampaignColumnId, rows: Totals[]): boolean {
  if (!STRUCTURAL_NULLABLE_IDS.includes(id)) return true;
  return rows.some((r) => structuralRawValue(id, r) !== null);
}

/** `originalNameById` is only ever passed for a full admin's own unrestricted export (never a client-scoped one) — see Recipient.isClientScoped at the call site — adding the one extra "Nome original" column admins get to cross-reference the cleaned display name against. */
function buildCampaignsCsv(campaigns: CampaignInsight[], allowed: AllowedColumns, originalNameById: Map<string, string> | null): string {
  const hasGoogle = campaigns.some((c) => isGoogleRow(c.accountId));
  const hasMeta = campaigns.some((c) => !isGoogleRow(c.accountId));
  const showPlatform = hasGoogle && isAllowed(allowed, "platform");
  const header = ["Campanha"];
  if (originalNameById) header.push("Nome original");
  if (showPlatform) header.push("Plataforma");
  if (isAllowed(allowed, "account")) header.push("Conta");
  if (isAllowed(allowed, "objective")) header.push(hasGoogle ? "Objetivo / tipo" : "Objetivo", "Finalidade");
  if (isAllowed(allowed, "status")) header.push("Status");
  // Each campaign's result in its own unit (objective-groups.ts): "320 seguidores", "45 leads".
  header.push("Resultado");
  if (isAllowed(allowed, "spend")) header.push("Custo por resultado");
  const metaCampaigns = campaigns.filter((c) => !isGoogleRow(c.accountId));
  const metricIds = [
    ...CAMPAIGN_METRIC_IDS.filter((id) => isAllowed(allowed, id) && (META_ONLY_IDS.has(id) ? hasMeta && isColumnPopulated(id, metaCampaigns) : isColumnPopulated(id, campaigns))),
    ...googleMetricIds(campaigns, allowed),
  ];
  for (const id of metricIds) header.push(id === "reach" ? "Alcance (campanha, não some entre linhas)" : (METRIC_COLUMN_LABELS[id] ?? id));
  const shareIds = GOOGLE_SHARE_IDS.filter((id) => isAllowed(allowed, id) && campaigns.some((c) => isGoogleRow(c.accountId) && c[id] != null));
  for (const id of shareIds) header.push(METRIC_COLUMN_LABELS[id] ?? id);

  const rows = metaFirst(campaigns).map((c) => {
    const google = isGoogleRow(c.accountId);
    const row = [c.campaignName];
    if (originalNameById) row.push(originalNameById.get(c.campaignId) ?? c.campaignName);
    if (showPlatform) row.push(PLATFORM_LABEL[google ? "google" : "meta"]);
    if (isAllowed(allowed, "account")) row.push(c.accountName);
    const group = objectiveGroupOf(c);
    const result = groupResult(group, [c]);
    if (isAllowed(allowed, "objective")) row.push(objectiveLabel(c.objective), OBJECTIVE_GROUP_INFO[group].label);
    if (isAllowed(allowed, "status")) row.push(statusLabel(c.status));
    row.push(resultPhrase(result));
    if (isAllowed(allowed, "spend")) {
      row.push(result.costPerResult === null ? "—" : `${formatCurrencyBRL(result.costPerResult)}${group === "awareness" ? " por mil pessoas" : ""}`);
    }
    for (const id of metricIds) row.push(google && META_ONLY_IDS.has(id) ? "—" : (metricCell(id, c) ?? "—"));
    for (const id of shareIds) row.push(google ? shareCell(c[id]) : "—");
    return row;
  });

  return rowsToCsv([header, ...rows]);
}

function buildAccountSummaryCsv(campaigns: CampaignInsight[], allowed: AllowedColumns): string {
  const byAccount = new Map<string, { name: string; campaigns: CampaignInsight[] }>();
  for (const c of campaigns) {
    const entry = byAccount.get(c.accountId) ?? { name: c.accountName, campaigns: [] };
    entry.campaigns.push(c);
    byAccount.set(c.accountId, entry);
  }

  const hasGoogle = campaigns.some((c) => isGoogleRow(c.accountId));
  const hasMeta = campaigns.some((c) => !isGoogleRow(c.accountId));
  const showPlatform = hasGoogle && isAllowed(allowed, "platform");
  const header = ["Conta"];
  if (showPlatform) header.push("Plataforma");
  header.push("Campanhas");
  const metaCampaigns = campaigns.filter((c) => !isGoogleRow(c.accountId));
  const metricIds = [
    ...ACCOUNT_SUMMARY_METRIC_IDS.filter((id) => isAllowed(allowed, id) && (META_ONLY_IDS.has(id) ? hasMeta && isColumnPopulated(id, metaCampaigns) : isColumnPopulated(id, campaigns))),
    ...googleMetricIds(campaigns, allowed),
  ];
  for (const id of metricIds) header.push(METRIC_COLUMN_LABELS[id] ?? id);

  const entries = metaFirst([...byAccount.entries()].map(([accountId, entry]) => ({ accountId, ...entry })));
  const rows = entries.map((entry) => {
    const google = isGoogleRow(entry.accountId);
    const totals = sumTotals(entry.campaigns);
    const row = [entry.name];
    if (showPlatform) row.push(PLATFORM_LABEL[google ? "google" : "meta"]);
    row.push(String(entry.campaigns.length));
    for (const id of metricIds) row.push(google && META_ONLY_IDS.has(id) ? "—" : (metricCell(id, totals) ?? "—"));
    return row;
  });

  return rowsToCsv([header, ...rows]);
}

// Ad-level quality/engagement/conversion rankings and creative fields
// (thumbnail, title, body, CTA) aren't part of CampaignColumnId at all —
// same as the live dashboard's own ad cards, they're visible to anyone who
// can reach the campaigns data, with no separate granular toggle. Only the
// underlying performance metrics (spend/impressions/clicks/reach/
// conversations) go through the usual allowedColumns gate.
const AD_METRIC_IDS: CampaignColumnId[] = ["spend", "impressions", "clicks", "linkClicks", "reach", "conversations"];

function buildAdsCsv(
  ads: AdInsight[],
  campaigns: CampaignInsight[],
  adSets: AdSetInsight[],
  allowed: AllowedColumns,
  originalAdNameById: Map<string, string> | null
): string {
  const campaignNameById = new Map(campaigns.map((c) => [c.campaignId, c.campaignName]));
  const adSetNameById = new Map(adSets.map((a) => [a.adSetId, a.adSetName]));

  const header = ["Campanha", "Conjunto", "Anúncio"];
  if (originalAdNameById) header.push("Nome original");
  if (isAllowed(allowed, "status")) header.push("Status");
  const metricIds = AD_METRIC_IDS.filter((id) => isAllowed(allowed, id));
  for (const id of metricIds) header.push(METRIC_COLUMN_LABELS[id] ?? id);
  header.push(
    "Ranking de qualidade",
    "Ranking de engajamento",
    "Ranking de conversão",
    "Título do criativo",
    "Corpo do criativo",
    "Chamada para ação (CTA)",
    "URL da miniatura"
  );

  const rows = ads.map((ad) => {
    const row = [campaignNameById.get(ad.campaignId) ?? "—", adSetNameById.get(ad.adSetId) ?? "—", ad.adName];
    if (originalAdNameById) row.push(originalAdNameById.get(ad.adId) ?? ad.adName);
    if (isAllowed(allowed, "status")) row.push(statusLabel(ad.status));
    for (const id of metricIds) row.push(metricCell(id, ad) ?? "—");
    row.push(
      ad.qualityRanking ? qualityRankingLabel(ad.qualityRanking) : "—",
      ad.engagementRateRanking ? qualityRankingLabel(ad.engagementRateRanking) : "—",
      ad.conversionRateRanking ? qualityRankingLabel(ad.conversionRateRanking) : "—",
      ad.creativeTitle ?? "—",
      ad.creativeBody ?? "—",
      ad.callToAction ? ctaLabel(ad.callToAction) : "—",
      ad.thumbnailUrl ?? "—"
    );
    return row;
  });

  return rowsToCsv([header, ...rows]);
}

// "Palavras-chave e termos de pesquisa (Google)": every keyword and search
// term Google returned for the Google campaigns in the export (the 200 with
// the most spend per account and list), one list after the other.
function buildGoogleTermsCsv(
  insights: Awaited<ReturnType<typeof getGoogleSearchInsights>>,
  campaigns: CampaignInsight[],
  allowed: AllowedColumns
): string {
  const byId = new Map(campaigns.filter((c) => isGoogleRow(c.accountId)).map((c) => [c.campaignId, c]));
  const showAccount = isAllowed(allowed, "account");
  const metricCols: { label: string; id: CampaignColumnId; cell: (r: GoogleSegmentMetrics) => string }[] = [
    { label: "Investimento", id: "spend", cell: (r) => formatCurrencyBRL(r.spend) },
    { label: "Impressões", id: "impressions", cell: (r) => formatInteger(r.impressions) },
    { label: "Cliques", id: "clicks", cell: (r) => formatInteger(r.clicks) },
    { label: "CTR", id: "ctr", cell: (r) => (r.impressions > 0 ? formatPercent((r.clicks / r.impressions) * 100) : "—") },
    { label: "CPC", id: "cpc", cell: (r) => (r.clicks > 0 ? formatCurrencyBRL(r.spend / r.clicks) : "—") },
    { label: "Conversões (Google)", id: "googleConversions", cell: (r) => formatDecimalCount(r.conversions) },
    { label: "Custo por conversão (Google)", id: "costPerGoogleConversion", cell: (r) => (r.conversions > 0 ? formatCurrencyBRL(r.spend / r.conversions) : "—") },
    { label: "Valor de conversão (Google)", id: "googleConversionsValue", cell: (r) => (r.conversionsValue > 0 ? formatCurrencyBRL(r.conversionsValue) : "—") },
  ];
  const metrics = metricCols.filter((m) => isAllowed(allowed, m.id));
  const header = ["Tipo", "Palavra-chave ou termo pesquisado", "Correspondência / situação", "Índice de qualidade", "Campanha", "Grupo de anúncios"];
  if (showAccount) header.push("Conta");
  header.push(...metrics.map((m) => m.label));

  const bySpend = <T extends { campaignId: string; spend: number }>(rows: T[]) => rows.filter((r) => byId.has(r.campaignId)).sort((a, b) => b.spend - a.spend);
  const accountOf = (campaignId: string) => byId.get(campaignId)?.accountName.replace(/^Google Ads · /, "") ?? "";
  const rows: string[][] = [
    ...bySpend(insights.keywords).map((k) => [
      "Palavra-chave",
      k.text,
      k.matchType ? (GOOGLE_MATCH_TYPE_LABEL[k.matchType] ?? k.matchType) : "—",
      k.qualityScore === null ? "—" : `${k.qualityScore}/10`,
      k.campaignName,
      k.adGroupName,
      ...(showAccount ? [accountOf(k.campaignId)] : []),
      ...metrics.map((m) => m.cell(k)),
    ]),
    ...bySpend(insights.searchTerms).map((t) => [
      "Termo de pesquisa",
      t.term,
      t.status ? (GOOGLE_SEARCH_TERM_STATUS_LABEL[t.status] ?? t.status) : "—",
      "—",
      t.campaignName,
      t.adGroupName,
      ...(showAccount ? [accountOf(t.campaignId)] : []),
      ...metrics.map((m) => m.cell(t)),
    ]),
  ];
  return rowsToCsv([header, ...rows]);
}

function slugify(value: string): string {
  return (
    value
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "relatorio"
  );
}

export async function POST(req: NextRequest) {
  const scope = await sessionScopeFromRequest(req);
  if (!hasDataAccess(scope)) {
    return NextResponse.json({ error: "Sessão inválida ou expirada. Faça login novamente." }, { status: 401 });
  }
  if (!isFullAdmin(scope) && !isActionAllowed(scope.permissions, "export_reports")) {
    return NextResponse.json({ error: "Sem permissão para gerar relatórios." }, { status: 403 });
  }

  let body: RequestBody;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Requisição inválida." }, { status: 400 });
  }

  const kind =
    body.kind === "account-summary"
      ? "account-summary"
      : body.kind === "campaigns"
        ? "campaigns"
        : body.kind === "ads"
          ? "ads"
          : body.kind === "google-terms"
            ? "google-terms"
            : null;
  if (!kind) {
    return NextResponse.json({ error: "Tipo de exportação inválido." }, { status: 400 });
  }
  const filters = sanitizeReportFilters(body.filters);
  if (!filters) {
    return NextResponse.json({ error: "Filtros de relatório inválidos." }, { status: 400 });
  }
  const recipientClientId = typeof body.recipientClientId === "string" && body.recipientClientId.trim() ? body.recipientClientId.trim() : null;

  const recipient = await resolveRecipient(scope, recipientClientId);
  if (isRecipientError(recipient)) {
    return NextResponse.json({ error: recipient.error }, { status: recipient.status });
  }

  const effectiveFilters = applyHiddenFilters(filters, recipient.permissions);
  const allowedColumns = buildAllowedColumns(recipient.permissions);

  try {
    const { freshData, filteredCampaigns, scopedAdSets, selectedAdSetIds, resolvedAccountIds, rawNameById } = await fetchFilteredReportData(
      effectiveFilters,
      recipient
    );
    // Only a full admin's own unrestricted export ("Visão administrativa
    // completa", never one scoped to a named client) gets the original,
    // un-stripped Meta names alongside the cleaned display name.
    const originalCampaignNameById = recipient.isClientScoped ? null : rawNameById.campaigns;
    const originalAdNameById = recipient.isClientScoped ? null : rawNameById.ads;

    // Same client-name rule as the PDF route (Parte 2): the file is named
    // after the business the export actually covers, never the viewer's own
    // identity nor a bare "mais de um cliente" fallback label.
    const reportSettings = resolveReportSettings(scope.permissions, roleKindFor(scope));
    const clientResolution = await resolveReportClients(resolvedAccountIds);
    if (clientResolution.kind === "multiple" && !reportSettings.canMultiClient) {
      return NextResponse.json(
        { error: "Seu usuário não pode gerar exportações com mais de um cliente (múltiplas contas). Restrinja o filtro de contas a um único cliente." },
        { status: 403 }
      );
    }
    const resolvedClientLabel = clientResolution.kind === "single" ? clientResolution.client.label : null;
    const isMultiClient = clientResolution.kind === "multiple";
    let csv: string;
    let kindSlug: string;
    if (kind === "campaigns") {
      csv = buildCampaignsCsv(filteredCampaigns, allowedColumns, originalCampaignNameById);
      kindSlug = "campanhas";
    } else if (kind === "account-summary") {
      csv = buildAccountSummaryCsv(filteredCampaigns, allowedColumns);
      kindSlug = "resumo-por-conta";
    } else if (kind === "google-terms") {
      const googleCampaigns = filteredCampaigns.filter((c) => isGoogleRow(c.accountId));
      if (googleCampaigns.length === 0) {
        return NextResponse.json({ error: "Esta planilha é do Google Ads, e o filtro escolhido não tem campanhas do Google Ads." }, { status: 400 });
      }
      const googleAccountIds = [...new Set(googleCampaigns.map((c) => c.accountId))];
      const insights = await getGoogleSearchInsights(googleAccountIds, freshData.resolvedRange);
      csv = buildGoogleTermsCsv(insights, googleCampaigns, allowedColumns);
      kindSlug = "palavras-chave-e-termos-google";
    } else {
      const filteredCampaignIds = new Set(filteredCampaigns.map((c) => c.campaignId));
      const scopedAds = freshData.ads.filter(
        (a) => filteredCampaignIds.has(a.campaignId) && (selectedAdSetIds === null || selectedAdSetIds.has(a.adSetId))
      );
      csv = buildAdsCsv(scopedAds, filteredCampaigns, scopedAdSets, allowedColumns, originalAdNameById);
      kindSlug = "criativos-e-qualidade";
    }

    const recipientSlug = isMultiClient ? "multiplas-contas" : slugify(resolvedClientLabel ?? "consolidado");
    const fileName = `${kindSlug}_${recipientSlug}_${effectiveFilters.period.kind === "custom" ? `${effectiveFilters.period.range.since}_a_${effectiveFilters.period.range.until}` : effectiveFilters.period.preset}.csv`;

    await writeAudit({
      actorUserId: scope.userId,
      actorLabel: scope.userName,
      actorKind: scope.kind === "staff" ? "admin" : "client",
      action: "report.generate",
      targetType: "report",
      targetLabel: isMultiClient ? "Múltiplas contas" : resolvedClientLabel ?? "Interno",
      metadata: { format: "csv", kind, recipientClientId },
    });

    // Leading BOM so Excel opens the accented pt-BR text as UTF-8 instead of guessing Latin-1 (matches the client-side downloadCsv helper's own format).
    const body = `﻿${csv}`;
    return new NextResponse(body, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${fileName}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    console.error("[api/analise/reports/csv]", err);
    const status = err instanceof MetaApiError ? 502 : 500;
    return NextResponse.json({ error: "Não foi possível gerar a exportação agora." }, { status });
  }
}
