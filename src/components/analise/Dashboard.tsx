"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { m, type Variants } from "framer-motion";
import type { AdSetInsight, CampaignInsight, DashboardData, Period } from "@/lib/meta-ads-types";
import type { ClientPermissions, ResolvedReportSettings } from "@/lib/client-permissions";
import type { ReportIndicatorId } from "@/lib/report-indicators";
import { objectiveLabel, statusLabel, buildDisplayNameMap } from "@/lib/campaign-labels";
import { formatCurrencyBRL, formatDecimalCount, formatInteger, formatPercent } from "@/lib/format";
import {
  sumTotals,
  ctr,
  cpc,
  cpm,
  costPerConversation,
  costPerForm,
  costPerGoogleConversion,
  pctChange,
  aggregateDailyByDate,
} from "@/lib/metrics";
import { computeStrategicInsights } from "@/lib/strategic-insights";
import { OBJECTIVE_NONE_KEY, filterCampaignsByIds, resolveIdFilter, toSavedIdFilter } from "@/lib/campaign-filters";
import { fetchDashboardData, fetchScopedReach, DashboardFetchError, type ScopedReachResult } from "@/lib/dashboard-fetch";
import { computeNarrowedCampaignIdsByAccount } from "@/lib/reach-scope";
import { primaryKpiIds, type KpiId } from "@/lib/kpi-hierarchy";
import type { DeltaPolarity } from "./KpiCard";
import IntelligenceSidebar, { SECTIONS, type SectionId } from "./IntelligenceSidebar";
import IntelligenceTopBar from "./IntelligenceTopBar";
import FilterBar from "./FilterBar";
import type { FilterOption } from "./MultiSelectFilter";
import KpiCard from "./KpiCard";
import TrendChart, { availableTrendMetric, type TrendMetric } from "./TrendChart";
import SpendDistributionChart from "./SpendDistributionChart";
import RankingChart from "./RankingChart";
import BreakdownAnalysis, { AGE_ORDER, GENDER_ORDER, GENDER_LABEL, PLATFORM_LABEL, DEVICE_LABEL } from "./BreakdownAnalysis";
import CampaignsTable from "./CampaignsTable";
import TopHoursTable from "./TopHoursTable";
import RankedEntityTable, { type RankedRow } from "./RankedEntityTable";
import StrategicInsightsPanel from "./StrategicInsightsPanel";
import StrategicInsightsCompact from "./StrategicInsightsCompact";
import IntelligenceBanner from "./IntelligenceBanner";
import ReportsPanel from "./ReportsPanel";
import IntegrationsPanel from "./IntegrationsPanel";
import { MascotTabBanner, MascotState } from "./Mascot";
import ConsultantWhatsAppButton from "./ConsultantWhatsAppButton";
import type { ConsultantInfo } from "@/lib/consultant-whatsapp";
import BudgetCard from "./BudgetCard";
import PlatformSplit from "./PlatformSplit";
import GoogleBreakdowns from "./GoogleBreakdowns";
import GoogleTopTerms from "./GoogleTopTerms";
import { OBJECTIVE_GROUP_INFO, resultPhrase, resultsByObjectiveGroup } from "@/lib/objective-groups";
import { matchesPlatform, platformOfAccount, sanitizePlatformFilter, type PlatformFilter } from "@/lib/ad-platforms";

type DashboardProps = {
  initialData: DashboardData;
  isAdmin: boolean;
  /** Internal Legado viewer (admin or analyst) — distinct from isAdmin, which gates admin-only actions. Controls how much infra/technical detail is shown, never data access. */
  isInternal: boolean;
  clientLabel: string | null;
  clientPermissions: ClientPermissions | null;
  dbConfigured: boolean;
  /** This viewer's named consultant contact, if their client has one configured — null falls back to Legado's general WhatsApp number. Always null for a staff/admin viewer (no single client bound to that session). */
  consultant: ConsultantInfo | null;
  /** This viewer's resolved report permissions (types allowed, can build/include internal/multi-client, default indicators) — see client-permissions.ts's resolveReportSettings, computed server-side from the session's own role/permissions. */
  reportSettings: ResolvedReportSettings;
  /** The global "uso interno" flag list (admin-set, see internal-indicators.ts) — which indicator ids the Montar relatório drawer must show locked/with a warning. */
  internalIndicatorIds: ReportIndicatorId[];
  /** GOOGLE_ADS_* credentials are set on the server — drives the Integrações card. Google Ads data itself comes inside initialData (ads-data.ts). */
  googleAdsConfigured: boolean;
};

const fadeUp: Variants = {
  hidden: { opacity: 0, y: 12 },
  visible: (i: number) => ({
    opacity: 1,
    y: 0,
    transition: { duration: 0.45, delay: i * 0.05, ease: [0.16, 1, 0.3, 1] as const },
  }),
};

const NONE_KEY = OBJECTIVE_NONE_KEY;

const META_ONLY_KPIS = new Set<KpiId>(["conversations", "costPerConversation", "forms", "costPerForm", "reach", "linkClicks"]);

/** Restores a previous session's Plataforma choice (anything unknown reads as "Meta + Google"). */
function restorePlatform(value: unknown, setter: (next: PlatformFilter) => void) {
  setter(sanitizePlatformFilter(value));
}

/** localStorage key for remembering the live dashboard's own filter selection (not the same thing as a saved report template) — restores on reload, survives switching between Visão geral/Campanhas/etc. since those never unmount this component anyway. */
const FILTERS_STORAGE_KEY = "legado-analise-filters-v1";

type PersistedFilters = {
  period: Period;
  compare: boolean;
  accountFilter: string[] | null;
  campaignFilter: string[] | null;
  adSetFilter: string[] | null;
  objectiveFilter: string[] | null;
  statusFilter: string[] | null;
  platformFilter?: PlatformFilter;
};

/** The quiet refresh: once a few seconds after the page opens, then every 5 minutes while it's in view. */
const FIRST_REFRESH_MS = 15_000;
const REFRESH_EVERY_MS = 5 * 60_000;
const formatClock = (at: number) => new Date(at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });

function uniqueOptions(campaigns: CampaignInsight[], key: (c: CampaignInsight) => string, label: (c: CampaignInsight) => string) {
  const seen = new Map<string, string>();
  for (const c of campaigns) {
    const id = key(c);
    if (!seen.has(id)) seen.set(id, label(c));
  }
  return [...seen.entries()].map(([id, l]) => ({ id, label: l }));
}

function uniqueAdSetOptions(adSets: AdSetInsight[]) {
  const seen = new Map<string, string>();
  for (const a of adSets) {
    if (!seen.has(a.adSetId)) seen.set(a.adSetId, a.adSetName);
  }
  return [...seen.entries()].map(([id, l]) => ({ id, label: l }));
}

type DailyAgg = {
  spend: number;
  impressions: number;
  clicks: number;
  linkClicks: number;
  conversations: number | null;
  reach: number;
  googleConversions?: number | null;
};

function sparklineFor(
  daily: DailyAgg[],
  metric:
    | "spend"
    | "impressions"
    | "clicks"
    | "ctr"
    | "cpc"
    | "cpm"
    | "linkClicks"
    | "conversations"
    | "costPerConversation"
    | "reach"
    | "googleConversions"
    | "costPerGoogleConversion"
) {
  return daily.map((d) => {
    switch (metric) {
      case "spend":
        return d.spend;
      case "impressions":
        return d.impressions;
      case "clicks":
        return d.clicks;
      case "ctr":
        return d.impressions > 0 ? (d.clicks / d.impressions) * 100 : 0;
      case "cpc":
        return d.clicks > 0 ? d.spend / d.clicks : 0;
      case "cpm":
        return d.impressions > 0 ? (d.spend / d.impressions) * 1000 : 0;
      case "linkClicks":
        return d.linkClicks;
      case "conversations":
        return d.conversations ?? 0;
      case "costPerConversation":
        return d.conversations !== null && d.conversations > 0 ? d.spend / d.conversations : 0;
      case "reach":
        return d.reach;
      case "googleConversions":
        return d.googleConversions ?? 0;
      case "costPerGoogleConversion":
        return d.googleConversions && d.googleConversions > 0 ? d.spend / d.googleConversions : 0;
    }
  });
}

export default function Dashboard({
  initialData,
  isAdmin,
  isInternal,
  clientLabel,
  clientPermissions,
  dbConfigured,
  consultant,
  reportSettings,
  internalIndicatorIds,
  googleAdsConfigured,
}: DashboardProps) {
  const hiddenFilterIds = useMemo(() => new Set<string>(clientPermissions?.hiddenFilters ?? []), [clientPermissions]);
  const hiddenColumnIds = useMemo(() => new Set<string>(clientPermissions?.hiddenColumns ?? []), [clientPermissions]);
  const hiddenSectionIds = useMemo(() => new Set<string>(clientPermissions?.hiddenSections ?? []), [clientPermissions]);

  const [data, setData] = useState(initialData);
  const [period, setPeriod] = useState<Period>(initialData.period);
  const [compare, setCompare] = useState(true);
  const [privacyMode, setPrivacyMode] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  // Números mais frescos (asked by Vitor, dez/2026): the page opens with what
  // the server had at hand and, a few seconds later, asks again — by then the
  // 5-minute Meta cache (meta-ads.ts) has refreshed in the background — and
  // then every 5 minutes while the tab is in view. Quietly: the filters stay
  // usable and nothing blinks; a failure keeps the numbers on screen.
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const live = useRef({ period, compare, isPending, busy: false, at: 0 });
  useEffect(() => {
    live.current = { ...live.current, period, compare, isPending };
  });
  const refreshQuietly = useCallback(async () => {
    const { period: p, compare: c, isPending: pending, busy } = live.current;
    if (pending || busy) return;
    live.current.busy = true;
    setRefreshing(true);
    try {
      const next = await fetchDashboardData(p, c);
      // The period changed meanwhile: the screen already asked for the new one.
      if (live.current.period === p && live.current.compare === c && !live.current.isPending) setData(next);
      live.current.at = Date.now();
      setUpdatedAt(Date.now());
    } catch {
      // Keeps the numbers on screen; the next round tries again.
    } finally {
      live.current.busy = false;
      setRefreshing(false);
    }
  }, []);
  useEffect(() => {
    const first = setTimeout(() => void refreshQuietly(), FIRST_REFRESH_MS);
    const tick = () => {
      if (document.visibilityState === "visible" && Date.now() - live.current.at >= REFRESH_EVERY_MS) void refreshQuietly();
    };
    const timer = setInterval(tick, 30_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [refreshQuietly]);

  const [section, setSection] = useState<SectionId>("overview");
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [trendMetric, setTrendMetric] = useState<TrendMetric>("spend");

  // Each filter dimension is stored as the same "saved selection" shape the
  // report-template flow already uses (campaign-filters.ts/report-data.ts):
  // null = "no restriction" (tracks whatever becomes available as data
  // reloads), a concrete list = an explicit narrowing that survives a data
  // reload by id, automatically dropping only the ids that stop existing
  // (resolveIdFilter) rather than the whole filter resetting to "all". This
  // is what makes every filter independent and cumulative — selecting one
  // never has to touch another's stored state.
  const [accountFilter, setAccountFilter] = useState<string[] | null>(null);
  const [campaignFilter, setCampaignFilter] = useState<string[] | null>(null);
  const [adSetFilter, setAdSetFilter] = useState<string[] | null>(null);
  const [objectiveFilter, setObjectiveFilter] = useState<string[] | null>(null);
  const [statusFilter, setStatusFilter] = useState<string[] | null>(null);
  // Meta + Google (ad-platforms.ts): narrows every number on screen to one
  // platform — offered only when this viewer has accounts on both.
  const [platformFilter, setPlatformFilter] = useState<PlatformFilter>("all");
  // Short-lived notice for the one allowed exception: a filter selection
  // that became impossible (e.g. a selected campaign's account was just
  // deselected) gets pruned automatically, and this says what/why.
  const [filterWarning, setFilterWarning] = useState<string | null>(null);

  const defaultPeriod: Period = initialData.period;

  useEffect(() => {
    if (!filterWarning) return;
    const t = setTimeout(() => setFilterWarning(null), 8000);
    return () => clearTimeout(t);
  }, [filterWarning]);

  // Restore a previous session's filters once on mount — never on a later
  // re-render, so this can't fight with the user's own subsequent changes.
  // A saved explicit list that resolves to zero matches against what this
  // viewer can actually see (stale data from a different account/session
  // sharing the same browser) is treated as absent instead of applied, so
  // it can never silently zero out every account/campaign on load.
  useEffect(() => {
    // No saved choice at all (first-ever visit, or storage unreadable) —
    // comparison defaults ON rather than inheriting the plain false the
    // initial, comparison-less server fetch rendered with.
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(FILTERS_STORAGE_KEY);
    } catch {
      refetch(initialData.period, true);
      return;
    }
    if (!raw) {
      refetch(initialData.period, true);
      return;
    }
    let saved: Partial<PersistedFilters> | null = null;
    try {
      saved = JSON.parse(raw) as Partial<PersistedFilters>;
    } catch {
      refetch(initialData.period, true);
      return;
    }
    if (!saved || typeof saved !== "object") {
      refetch(initialData.period, true);
      return;
    }

    const applyIfValid = (
      value: unknown,
      available: Iterable<string>,
      setter: (next: string[] | null) => void
    ) => {
      if (value === null) {
        setter(null);
        return;
      }
      if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) return;
      if (resolveIdFilter(value, available).size > 0) setter(value);
    };

    applyIfValid(saved.accountFilter, initialData.accounts.map((a) => a.id), setAccountFilter);
    applyIfValid(saved.campaignFilter, initialData.campaigns.map((c) => c.campaignId), setCampaignFilter);
    applyIfValid(saved.adSetFilter, initialData.adSets.map((a) => a.adSetId), setAdSetFilter);
    applyIfValid(
      saved.objectiveFilter,
      initialData.campaigns.map((c) => c.objective ?? NONE_KEY),
      setObjectiveFilter
    );
    applyIfValid(saved.statusFilter, initialData.campaigns.map((c) => c.status), setStatusFilter);
    restorePlatform(saved.platformFilter, setPlatformFilter);

    if (
      saved.period &&
      (JSON.stringify(saved.period) !== JSON.stringify(initialData.period) || Boolean(saved.compare) !== false)
    ) {
      refetch(saved.period, Boolean(saved.compare));
    }
    // Deliberately mount-only: this restores a previous session's filters
    // exactly once and must never re-fire on the state changes it itself
    // triggers (that would fight the user's own subsequent edits).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function refetch(nextPeriod: Period, nextCompare: boolean) {
    setPeriod(nextPeriod);
    setCompare(nextCompare);
    setError(null);
    startTransition(async () => {
      try {
        const nextData = await fetchDashboardData(nextPeriod, nextCompare);
        setData(nextData);
        live.current.at = Date.now();
        setUpdatedAt(Date.now());
      } catch (err) {
        setError(err instanceof DashboardFetchError ? err.message : "Falha de conexão ao buscar os dados.");
      }
    });
  }

  // Client-facing display names: strips internal team tags out of
  // campaign/ad set/ad names ("[LGD - João] [ENGAJAMENTO]...") everywhere a
  // client sees them — tables, charts, filter lists, insight text. Staff
  // (isInternal) keep seeing the original, unmodified names, same as
  // before this existed; these view* arrays are then used in place of
  // data.campaigns/adSets/ads for every name-bearing consumer below, but
  // never change any id, so filtering/sorting by id is unaffected.
  const campaignObjectiveById = useMemo(() => new Map(data.campaigns.map((c) => [c.campaignId, c.objective])), [data.campaigns]);
  const accountNameByIdForDisplay = useMemo(() => new Map(data.accounts.map((a) => [a.id, a.name])), [data.accounts]);
  const viewCampaigns = useMemo(() => {
    if (isInternal) return data.campaigns;
    const names = buildDisplayNameMap(
      data.campaigns.map((c) => ({ id: c.campaignId, rawName: c.campaignName, objective: c.objective, accountName: c.accountName }))
    );
    return data.campaigns.map((c) => ({ ...c, campaignName: names.get(c.campaignId) ?? c.campaignName }));
  }, [data.campaigns, isInternal]);
  const viewAdSets = useMemo(() => {
    if (isInternal) return data.adSets;
    const names = buildDisplayNameMap(
      data.adSets.map((a) => ({
        id: a.adSetId,
        rawName: a.adSetName,
        objective: campaignObjectiveById.get(a.campaignId) ?? null,
        accountName: accountNameByIdForDisplay.get(a.accountId) ?? "",
      }))
    );
    return data.adSets.map((a) => ({ ...a, adSetName: names.get(a.adSetId) ?? a.adSetName }));
  }, [data.adSets, campaignObjectiveById, accountNameByIdForDisplay, isInternal]);
  const viewAds = useMemo(() => {
    if (isInternal) return data.ads;
    const names = buildDisplayNameMap(
      data.ads.map((a) => ({
        id: a.adId,
        rawName: a.adName,
        objective: campaignObjectiveById.get(a.campaignId) ?? null,
        accountName: accountNameByIdForDisplay.get(a.accountId) ?? "",
      }))
    );
    return data.ads.map((a) => ({ ...a, adName: names.get(a.adId) ?? a.adName }));
  }, [data.ads, campaignObjectiveById, accountNameByIdForDisplay, isInternal]);
  const viewComparisonCampaigns = useMemo(() => {
    if (!data.comparison) return null;
    if (isInternal) return data.comparison.campaigns;
    const names = buildDisplayNameMap(
      data.comparison.campaigns.map((c) => ({ id: c.campaignId, rawName: c.campaignName, objective: c.objective, accountName: c.accountName }))
    );
    return data.comparison.campaigns.map((c) => ({ ...c, campaignName: names.get(c.campaignId) ?? c.campaignName }));
  }, [data.comparison, isInternal]);

  const hasMetaAccounts = useMemo(() => data.accounts.some((a) => platformOfAccount(a.id) === "meta"), [data.accounts]);
  const hasGoogleAccounts = useMemo(() => data.accounts.some((a) => platformOfAccount(a.id) === "google"), [data.accounts]);
  const showPlatformFilter = hasMetaAccounts && hasGoogleAccounts;
  // A stored "Só Google" can't narrow a dataset that has only one platform.
  const platform: PlatformFilter = showPlatformFilter ? platformFilter : "all";
  const platformCampaigns = useMemo(
    () => (platform === "all" ? viewCampaigns : viewCampaigns.filter((c) => matchesPlatform(c.accountId, platform))),
    [viewCampaigns, platform]
  );

  const accountOptions = useMemo(
    () => data.accounts.filter((a) => matchesPlatform(a.id, platform)).map((a) => ({ id: a.id, label: a.name })),
    [data.accounts, platform]
  );
  const campaignOptions = useMemo(
    () => uniqueOptions(platformCampaigns, (c) => c.campaignId, (c) => c.campaignName),
    [platformCampaigns]
  );
  const adSetOptions = useMemo(() => uniqueAdSetOptions(viewAdSets), [viewAdSets]);
  const objectiveOptions = useMemo(
    () => uniqueOptions(platformCampaigns, (c) => c.objective ?? NONE_KEY, (c) => objectiveLabel(c.objective)),
    [platformCampaigns]
  );
  const statusOptions = useMemo(
    () => uniqueOptions(platformCampaigns, (c) => c.status, (c) => statusLabel(c.status)),
    [platformCampaigns]
  );

  // The actual Sets every filter/derived memo below consumes — re-resolved
  // against whatever's currently available every time either side changes.
  // An untouched (null) filter always tracks "everything currently
  // available"; an explicit selection keeps exactly those ids that still
  // exist and silently drops the rest (e.g. a campaign with no activity in
  // a newly selected period) — never collapses back to "everything".
  const accountIds = useMemo(
    () => resolveIdFilter(accountFilter, accountOptions.map((o) => o.id)),
    [accountFilter, accountOptions]
  );

  // Who every "Falar com meu consultor" button and the report filename
  // preview should say this is ABOUT, for the current account-filter
  // selection — never the viewer's own display identity. A client session
  // always resolves to exactly its own company (no fetch needed — clientLabel
  // is already that). A staff session resolves server-side from the Meta
  // account ids actually in view, mirroring BudgetCard's own
  // fetch-on-accountIds-change pattern.
  const [reportClientLabel, setReportClientLabel] = useState<string | null>(clientLabel);
  const [reportIsMultiClient, setReportIsMultiClient] = useState(false);
  useEffect(() => {
    // clientLabel is already correct and never changes for a client
    // session — only a staff session needs this reactive, server-resolved
    // fetch as its account filter changes.
    if (!isInternal) return;
    let cancelled = false;
    const qs = accountIds.size > 0 ? `?accountIds=${[...accountIds].map(encodeURIComponent).join(",")}` : "";
    (async () => {
      try {
        const res = await fetch(`/api/analise/report-client-label/${qs}`);
        if (!res.ok) throw new Error("failed");
        const body = (await res.json()) as { label: string | null; isMultiClient: boolean };
        if (!cancelled) {
          setReportClientLabel(body.label);
          setReportIsMultiClient(body.isMultiClient);
        }
      } catch {
        if (!cancelled) {
          setReportClientLabel(null);
          setReportIsMultiClient(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [accountIds, isInternal, clientLabel]);
  const campaignIds = useMemo(
    () => resolveIdFilter(campaignFilter, campaignOptions.map((o) => o.id)),
    [campaignFilter, campaignOptions]
  );
  const adSetIds = useMemo(() => resolveIdFilter(adSetFilter, adSetOptions.map((o) => o.id)), [adSetFilter, adSetOptions]);
  const objectiveIds = useMemo(
    () => resolveIdFilter(objectiveFilter, objectiveOptions.map((o) => o.id)),
    [objectiveFilter, objectiveOptions]
  );
  const statusIds = useMemo(() => resolveIdFilter(statusFilter, statusOptions.map((o) => o.id)), [statusFilter, statusOptions]);

  // What the Campanha / Conjunto / Objetivo / Status lists OFFER (asked by
  // Vitor, dez/2026): only what exists in the selected clients — and, for
  // Conjunto, in the selected campaigns — instead of every client's. The
  // stored selections keep their meaning (resolved against everything
  // available, above): a change made in a narrowed list only touches the ids
  // that list shows, and "everything selected" still collapses to "all".
  const scopedCampaigns = useMemo(() => platformCampaigns.filter((c) => accountIds.has(c.accountId)), [platformCampaigns, accountIds]);
  const shownCampaignOptions = useMemo(() => uniqueOptions(scopedCampaigns, (c) => c.campaignId, (c) => c.campaignName), [scopedCampaigns]);
  const shownAdSetOptions = useMemo(
    () => uniqueAdSetOptions(viewAdSets.filter((a) => accountIds.has(a.accountId) && campaignIds.has(a.campaignId))),
    [viewAdSets, accountIds, campaignIds]
  );
  const shownObjectiveOptions = useMemo(
    () => uniqueOptions(scopedCampaigns, (c) => c.objective ?? NONE_KEY, (c) => objectiveLabel(c.objective)),
    [scopedCampaigns]
  );
  const shownStatusOptions = useMemo(() => uniqueOptions(scopedCampaigns, (c) => c.status, (c) => statusLabel(c.status)), [scopedCampaigns]);
  const shownSelection = (selected: Set<string>, shown: FilterOption[]) => new Set(shown.map((o) => o.id).filter((id) => selected.has(id)));
  /** A change in a narrowed list: the ids it shows become `next`; every other id keeps its current state. */
  const mergeShown = (current: Set<string>, shown: FilterOption[], next: Set<string>) => {
    const shownIds = new Set(shown.map((o) => o.id));
    const merged = new Set([...current].filter((id) => !shownIds.has(id)));
    for (const id of next) merged.add(id);
    return merged;
  };

  const campaignAccountById = useMemo(() => new Map(viewCampaigns.map((c) => [c.campaignId, c.accountId])), [viewCampaigns]);
  const adSetAccountById = useMemo(() => new Map(viewAdSets.map((a) => [a.adSetId, a.accountId])), [viewAdSets]);

  function setCampaignIds(next: Set<string>) {
    setCampaignFilter(toSavedIdFilter(next, campaignOptions));
  }
  function setAdSetIds(next: Set<string>) {
    setAdSetFilter(toSavedIdFilter(next, adSetOptions));
  }
  function setObjectiveIds(next: Set<string>) {
    setObjectiveFilter(toSavedIdFilter(next, objectiveOptions));
  }
  function setStatusIds(next: Set<string>) {
    setStatusFilter(toSavedIdFilter(next, statusOptions));
  }
  /** "Limpar filtros": every filter back to "all", the default period, no comparison. */
  function clearAllFilters() {
    setPlatformFilter("all");
    setAccountFilter(null);
    setCampaignFilter(null);
    setAdSetFilter(null);
    setObjectiveFilter(null);
    setStatusFilter(null);
    setFilterWarning(null);
    refetch(defaultPeriod, false);
  }

  // The one allowed exception to "a filter never touches another filter":
  // deselecting an account can make an explicitly-selected campaign/ad set
  // impossible to ever match again (each belongs to exactly one account).
  // Rather than leaving that dead selection silently stored, this prunes
  // only the ids that actually became unreachable and says so — everything
  // else (objective/status, every other account, period, comparison) is
  // left completely untouched.
  function setAccountIds(next: Set<string>) {
    const removedAccountIds = [...accountIds].filter((id) => !next.has(id));
    setAccountFilter(toSavedIdFilter(next, accountOptions));
    if (removedAccountIds.length === 0) return;

    const accountNameById = new Map(accountOptions.map((o) => [o.id, o.label]));
    const removedAccountNames = removedAccountIds.map((id) => accountNameById.get(id) ?? id);

    let removedCampaignCount = 0;
    if (campaignFilter !== null) {
      const keep = campaignFilter.filter((id) => {
        const owner = campaignAccountById.get(id);
        return owner === undefined || next.has(owner);
      });
      removedCampaignCount = campaignFilter.length - keep.length;
      if (removedCampaignCount > 0) setCampaignFilter(keep.length === campaignOptions.length ? null : keep);
    }

    let removedAdSetCount = 0;
    if (adSetFilter !== null) {
      const keep = adSetFilter.filter((id) => {
        const owner = adSetAccountById.get(id);
        return owner === undefined || next.has(owner);
      });
      removedAdSetCount = adSetFilter.length - keep.length;
      if (removedAdSetCount > 0) setAdSetFilter(keep.length === adSetOptions.length ? null : keep);
    }

    if (removedCampaignCount === 0 && removedAdSetCount === 0) return;
    const parts: string[] = [];
    if (removedCampaignCount > 0) parts.push(`${removedCampaignCount} campanha${removedCampaignCount === 1 ? "" : "s"}`);
    if (removedAdSetCount > 0) parts.push(`${removedAdSetCount} conjunto${removedAdSetCount === 1 ? "" : "s"} de anúncios`);
    const totalRemoved = removedCampaignCount + removedAdSetCount;
    const isSingleAccount = removedAccountNames.length === 1;
    const accountPhrase = isSingleAccount ? `da conta ${removedAccountNames[0]}` : `das contas ${removedAccountNames.join(", ")}`;
    const article = isSingleAccount ? "a conta" : "as contas";
    const verb = isSingleAccount ? "não está mais selecionada" : "não estão mais selecionadas";
    const sair = totalRemoved === 1 ? "saiu" : "saíram";
    setFilterWarning(`${parts.join(" e ")} ${accountPhrase} ${sair} do filtro porque ${article} ${verb}.`);
  }

  // Persists every change (filters, period, comparison) so a reload or a
  // switch away and back to /analise restores exactly what was active —
  // only the "Limpar filtros" button (FilterBar's clearAll) is allowed to
  // zero all of this out, by setting every filter back to null/default,
  // which this effect then persists like any other change.
  useEffect(() => {
    const toSave: PersistedFilters = {
      period,
      compare,
      accountFilter,
      campaignFilter,
      adSetFilter,
      objectiveFilter,
      statusFilter,
      platformFilter,
    };
    try {
      localStorage.setItem(FILTERS_STORAGE_KEY, JSON.stringify(toSave));
    } catch {
      // localStorage unavailable (private browsing, quota) — filters simply won't survive a reload.
    }
  }, [period, compare, accountFilter, campaignFilter, adSetFilter, objectiveFilter, statusFilter, platformFilter]);

  // Shared with the report-template generation flow (ReportsPanel.tsx) via
  // campaign-filters.ts, so a generated report's campaign selection always
  // matches what the same filters would show on screen — including the
  // Conjunto filter's "only narrows once actually narrowed" nuance.
  const filteredCampaigns = useMemo(
    () => filterCampaignsByIds(viewCampaigns, viewAdSets, { accountIds, campaignIds, adSetIds, objectiveIds, statusIds }),
    [viewCampaigns, viewAdSets, accountIds, campaignIds, adSetIds, objectiveIds, statusIds]
  );

  const filteredAdSets = useMemo(() => {
    const visibleCampaignIds = new Set(filteredCampaigns.map((c) => c.campaignId));
    return viewAdSets.filter((a) => adSetIds.has(a.adSetId) && visibleCampaignIds.has(a.campaignId));
  }, [viewAdSets, adSetIds, filteredCampaigns]);

  // Same membership rule as filteredAdSets: an ad only shows if its own ad
  // set is selected AND its campaign is still visible after every other
  // filter — so an ad never appears "orphaned" under a campaign the rest of
  // the filters have already hidden.
  const filteredAds = useMemo(() => {
    const visibleCampaignIds = new Set(filteredCampaigns.map((c) => c.campaignId));
    return viewAds.filter((ad) => adSetIds.has(ad.adSetId) && visibleCampaignIds.has(ad.campaignId));
  }, [viewAds, adSetIds, filteredCampaigns]);

  // Audience demographics are account-level only (Meta doesn't break them
  // down by campaign) — scoped by the account/client filter alone, same as
  // the Alcance KPI.
  const filteredAudience = useMemo(
    () => data.audience.filter((a) => accountIds.has(a.accountId)),
    [data.audience, accountIds]
  );

  // Region is also account-level only, same scoping as the audience segments above.
  const filteredRegions = useMemo(
    () => data.regions.filter((r) => accountIds.has(r.accountId)),
    [data.regions, accountIds]
  );
  // Platform/placement/device/country/hour breakdowns are also account-level only.
  const filteredPlatforms = useMemo(
    () => data.platforms.filter((p) => accountIds.has(p.accountId)),
    [data.platforms, accountIds]
  );
  const filteredDevices = useMemo(
    () => data.devices.filter((d) => accountIds.has(d.accountId)),
    [data.devices, accountIds]
  );
  const filteredHours = useMemo(
    () => data.hours.filter((h) => accountIds.has(h.accountId)),
    [data.hours, accountIds]
  );

  // Flat, cross-campaign views for the Campanhas page's "Conjuntos" and
  // "Melhores anúncios" sections — campaign/account names aren't on
  // AdSetInsight/AdInsight themselves, so they're joined in here once
  // rather than repeated per row inside RankedEntityTable.
  const campaignNameById = useMemo(() => new Map(viewCampaigns.map((c) => [c.campaignId, c.campaignName])), [viewCampaigns]);
  const accountNameById = useMemo(() => new Map(data.accounts.map((a) => [a.id, a.name])), [data.accounts]);

  const adSetRows: RankedRow[] = useMemo(
    () =>
      filteredAdSets.map((a) => ({
        id: a.adSetId,
        name: a.adSetName,
        campaignName: campaignNameById.get(a.campaignId) ?? "—",
        accountName: accountNameById.get(a.accountId) ?? "—",
        status: a.status,
        spend: a.spend,
        impressions: a.impressions,
        clicks: a.clicks,
        linkClicks: a.linkClicks,
        conversations: a.conversations,
        reach: a.reach,
      })),
    [filteredAdSets, campaignNameById, accountNameById]
  );

  const adRows: RankedRow[] = useMemo(
    () =>
      filteredAds.map((ad) => ({
        id: ad.adId,
        name: ad.adName,
        campaignName: campaignNameById.get(ad.campaignId) ?? "—",
        accountName: accountNameById.get(ad.accountId) ?? "—",
        status: ad.status,
        spend: ad.spend,
        impressions: ad.impressions,
        clicks: ad.clicks,
        linkClicks: ad.linkClicks,
        conversations: ad.conversations,
        reach: ad.reach,
        thumbnailUrl: ad.thumbnailUrl,
        isVideo: ad.videoViews !== null,
        creativeTitle: ad.creativeTitle,
        creativeBody: ad.creativeBody,
        callToAction: ad.callToAction,
      })),
    [filteredAds, campaignNameById, accountNameById]
  );

  // Comparison is scoped only by the client (account) filter — never by the
  // campaign/objective/status filters, whose option lists are built from the
  // *current* period's campaign roster. A campaign that only ran in the
  // previous period wouldn't be selectable there, and filtering the
  // comparison set the same way would silently drop it from the "vs.
  // previous period" totals instead of correctly counting it.
  const comparisonCampaigns = useMemo(
    () => (viewComparisonCampaigns ? viewComparisonCampaigns.filter((c) => accountIds.has(c.accountId)) : null),
    [viewComparisonCampaigns, accountIds]
  );
  const comparisonByCampaignId = useMemo(
    () => (comparisonCampaigns ? new Map(comparisonCampaigns.map((c) => [c.campaignId, c])) : null),
    [comparisonCampaigns]
  );

  const dailyFiltered = useMemo(() => aggregateDailyByDate(data.daily, accountIds), [data.daily, accountIds]);
  const comparisonDailyFiltered = useMemo(
    () => (data.comparison ? aggregateDailyByDate(data.comparison.daily, accountIds) : null),
    [data.comparison, accountIds]
  );

  const totals = useMemo(() => sumTotals(filteredCampaigns), [filteredCampaigns]);
  const comparisonTotals = useMemo(
    () => (comparisonCampaigns ? sumTotals(comparisonCampaigns) : null),
    [comparisonCampaigns]
  );

  // Reach is only ever summed per account, never per campaign or per day —
  // Meta already deduplicates it within one account-level call for the whole
  // period, and re-summing a finer breakdown would count the same person
  // again for every campaign or day that reached them. This is the correct
  // number ONLY when every campaign in each selected account is still in
  // view — the moment the campaign/ad set/objective/status filters narrow
  // an account's own campaign set, this whole-account figure stops being a
  // valid answer for "reach of what's currently shown" and the scoped fetch
  // below takes over instead.
  const wholeAccountTotalReach = useMemo(
    () => data.accountReach.filter((r) => accountIds.has(r.accountId)).reduce((sum, r) => sum + r.reach, 0),
    [data.accountReach, accountIds]
  );
  const wholeAccountComparisonReach = useMemo(
    () =>
      data.comparison
        ? data.comparison.accountReach.filter((r) => accountIds.has(r.accountId)).reduce((sum, r) => sum + r.reach, 0)
        : null,
    [data.comparison, accountIds]
  );

  const scopedAccountReach = useMemo(
    () => data.accountReach.filter((r) => accountIds.has(r.accountId)),
    [data.accountReach, accountIds]
  );
  const scopedComparisonAccountReach = useMemo(
    () => (data.comparison ? data.comparison.accountReach.filter((r) => accountIds.has(r.accountId)) : null),
    [data.comparison, accountIds]
  );

  // ---- Campaign-narrowed reach (see comment on wholeAccountTotalReach) ----
  // An account is "narrowed" the moment its filtered campaign subset is
  // smaller than its full roster — shared with ReportsPanel.tsx's
  // template-based generation flow so both agree on exactly when the
  // whole-account reach number stops being valid.
  const narrowedCampaignIdsByAccount = useMemo(
    () => computeNarrowedCampaignIdsByAccount(viewCampaigns, filteredCampaigns, accountIds),
    [viewCampaigns, filteredCampaigns, accountIds]
  );

  const isReachNarrowed = Object.keys(narrowedCampaignIdsByAccount).length > 0;

  const [scopedReachStatus, setScopedReachStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [scopedReachResult, setScopedReachResult] = useState<ScopedReachResult | null>(null);
  const scopedReachRequestId = useRef(0);

  useEffect(() => {
    // Nothing to fetch once un-narrowed — and nothing to reset either, since
    // every consumer below (totalReachOutcome, comparisonReachOutcome,
    // reachPending) checks isReachNarrowed before ever looking at this
    // status/result pair, so a stale "loading"/"error" left over from a
    // previous narrowed filter is simply never read.
    if (!isReachNarrowed) return;
    const requestId = ++scopedReachRequestId.current;
    (async () => {
      setScopedReachStatus("loading");
      try {
        const result = await fetchScopedReach(period, compare, narrowedCampaignIdsByAccount);
        if (scopedReachRequestId.current !== requestId) return; // superseded by a newer filter change
        setScopedReachResult(result);
        setScopedReachStatus("ready");
      } catch {
        if (scopedReachRequestId.current !== requestId) return;
        setScopedReachResult(null);
        setScopedReachStatus("error");
      }
    })();
  }, [isReachNarrowed, period, compare, narrowedCampaignIdsByAccount]);

  // Never silently falls back to the whole-account number once narrowed:
  // "ok" only once the scoped call actually confirms a value for every
  // narrowed account; otherwise the KPI shows a loading or explicit
  // unavailable state instead of a wrong-but-plausible-looking one.
  const totalReachOutcome = useMemo((): { value: number | null; status: "ok" | "loading" | "error" } => {
    if (!isReachNarrowed) return { value: wholeAccountTotalReach, status: "ok" };
    if (scopedReachStatus !== "ready" || !scopedReachResult) {
      return { value: null, status: scopedReachStatus === "error" ? "error" : "loading" };
    }
    const failed = new Set(scopedReachResult.failedAccountIds);
    if (Object.keys(narrowedCampaignIdsByAccount).some((id) => failed.has(id))) return { value: null, status: "error" };
    const scopedMap = new Map(scopedReachResult.currentReach.map((r) => [r.accountId, r.reach]));
    let sum = 0;
    for (const accountId of accountIds) {
      sum +=
        narrowedCampaignIdsByAccount[accountId] !== undefined
          ? (scopedMap.get(accountId) ?? 0)
          : (scopedAccountReach.find((r) => r.accountId === accountId)?.reach ?? 0);
    }
    return { value: sum, status: "ok" };
  }, [isReachNarrowed, wholeAccountTotalReach, scopedReachStatus, scopedReachResult, narrowedCampaignIdsByAccount, accountIds, scopedAccountReach]);

  const comparisonReachOutcome = useMemo((): { value: number | null; status: "ok" | "loading" | "error" } => {
    if (!compare) return { value: null, status: "ok" };
    if (!isReachNarrowed) return { value: wholeAccountComparisonReach, status: "ok" };
    if (scopedReachStatus !== "ready" || !scopedReachResult || !scopedReachResult.previousReach) {
      return { value: null, status: scopedReachStatus === "error" ? "error" : "loading" };
    }
    const failed = new Set(scopedReachResult.failedAccountIds);
    if (Object.keys(narrowedCampaignIdsByAccount).some((id) => failed.has(id))) return { value: null, status: "error" };
    const scopedMap = new Map(scopedReachResult.previousReach.map((r) => [r.accountId, r.reach]));
    let sum = 0;
    for (const accountId of accountIds) {
      sum +=
        narrowedCampaignIdsByAccount[accountId] !== undefined
          ? (scopedMap.get(accountId) ?? 0)
          : (scopedComparisonAccountReach?.find((r) => r.accountId === accountId)?.reach ?? 0);
    }
    return { value: sum, status: "ok" };
  }, [
    compare,
    isReachNarrowed,
    wholeAccountComparisonReach,
    scopedReachStatus,
    scopedReachResult,
    narrowedCampaignIdsByAccount,
    accountIds,
    scopedComparisonAccountReach,
  ]);

  // Gates ad-hoc PDF generation while the scoped reach recalculation for the
  // current campaign/ad set/objective/status filters is still in flight —
  // the server route recomputes reach itself from the submitted filters, so
  // this only prevents firing a request while this screen's own filters are
  // still settling, never a stand-in for the server's own computation.
  const reachPending = isReachNarrowed && scopedReachStatus === "loading";

  const totalCtr = ctr(totals);
  const totalCpc = cpc(totals);
  const totalCpm = cpm(totals);

  // Per platform: Meta's conversations and Google's conversions are shown
  // side by side, each with its own cost — a Google conversion's cost is
  // Google's spend over Google's conversions, never the combined spend.
  const metaCampaignsInView = useMemo(() => filteredCampaigns.filter((c) => platformOfAccount(c.accountId) === "meta"), [filteredCampaigns]);
  const googleCampaignsInView = useMemo(() => filteredCampaigns.filter((c) => platformOfAccount(c.accountId) === "google"), [filteredCampaigns]);
  const googleInView = googleCampaignsInView.length > 0;
  const metaTotals = useMemo(() => sumTotals(metaCampaignsInView), [metaCampaignsInView]);
  const googleTotals = useMemo(() => sumTotals(googleCampaignsInView), [googleCampaignsInView]);
  const comparisonGoogleTotals = useMemo(
    () => (comparisonCampaigns ? sumTotals(comparisonCampaigns.filter((c) => platformOfAccount(c.accountId) === "google")) : null),
    [comparisonCampaigns]
  );
  const totalCostPerGoogleConversion = costPerGoogleConversion(googleTotals);
  // Google's breakdowns come per campaign: the campaigns in view (after every
  // filter) decide which rows count, same as the KPIs above them.
  const googleBreakdownsInView = useMemo(() => {
    if (!data.google || !googleInView) return null;
    const campaignIdsInView = new Set(googleCampaignsInView.map((c) => c.campaignId));
    const inView = <T extends { campaignId: string }>(rows: T[]) => rows.filter((r) => campaignIdsInView.has(r.campaignId));
    return {
      conversionActions: inView(data.google.conversionActions),
      devices: inView(data.google.devices),
      regions: inView(data.google.regions),
      days: inView(data.google.days),
      hours: inView(data.google.hours),
    };
  }, [data.google, googleInView, googleCampaignsInView]);
  const googleAccountIdsInView = useMemo(() => [...new Set(googleCampaignsInView.map((c) => c.accountId))], [googleCampaignsInView]);
  const googleCampaignIdsInView = useMemo(() => googleCampaignsInView.map((c) => c.campaignId), [googleCampaignsInView]);
  // Meta's cost per conversation divides Meta's spend only (Google's spend
  // never buys a Meta conversation); same for its comparison and its daily
  // line in the trend chart.
  const totalCostPerConversation = costPerConversation(metaTotals);
  const comparisonMetaTotals = useMemo(
    () => (comparisonCampaigns ? sumTotals(comparisonCampaigns.filter((c) => platformOfAccount(c.accountId) === "meta")) : null),
    [comparisonCampaigns]
  );

  // Análises estratégicas stay on Meta's numbers (decided with Vitor): their
  // rules read Meta objectives, frequency and conversations.
  const metaAccountIdsInView = useMemo(() => new Set([...accountIds].filter((id) => platformOfAccount(id) === "meta")), [accountIds]);
  const metaDailyFiltered = useMemo(() => aggregateDailyByDate(data.daily, metaAccountIdsInView), [data.daily, metaAccountIdsInView]);
  const metaComparisonCampaigns = useMemo(
    () => (comparisonCampaigns ? comparisonCampaigns.filter((c) => platformOfAccount(c.accountId) === "meta") : null),
    [comparisonCampaigns]
  );
  const insights = useMemo(
    () =>
      computeStrategicInsights({
        campaigns: metaCampaignsInView,
        comparisonCampaigns: metaComparisonCampaigns,
        daily: metaDailyFiltered,
        resolvedRange: data.resolvedRange,
        partialAccountNames: data.partialAccounts.filter((a) => platformOfAccount(a.id) === "meta").map((a) => a.name),
      }),
    [metaCampaignsInView, metaComparisonCampaigns, metaDailyFiltered, data.resolvedRange, data.partialAccounts]
  );

  // One card per result KIND actually present among the filtered campaigns
  // (never one combined number) — a lead and a conversation aren't
  // interchangeable units, so each kind sums only its own campaigns.
  // One card per objective actually on screen (objective-groups.ts): each
  // with its own result in its own unit — a follower is never added to a lead.
  const resultsByObjective = useMemo(() => resultsByObjectiveGroup(filteredCampaigns), [filteredCampaigns]);

  function focusCampaign(campaignId: string | null) {
    setCampaignIds(campaignId ? new Set([campaignId]) : new Set(campaignOptions.map((o) => o.id)));
  }

  // Never navigates to a section this client's permissions hid — the
  // sidebar already only offers visible sections, but these are also
  // reachable from cross-links (e.g. "Ver análise completa" on Overview).
  function goToSection(id: SectionId) {
    if (hiddenSectionIds.has(id)) return;
    setSection(id);
  }

  function showFlaggedCampaigns(ids: string[]) {
    if (ids.length === 0) return;
    setCampaignIds(new Set(ids));
    goToSection("campaigns");
  }

  const kpis: Array<{
    id: KpiId;
    label: string;
    value: string;
    unavailableReason?: string;
    delta?: number | null;
    deltaPolarity: DeltaPolarity;
    sparkline?: number[];
    tooltip: string;
  }> = [
    {
      id: "spend",
      label: "Investimento",
      value: formatCurrencyBRL(totals.spend),
      delta: compare && !isPending ? (comparisonTotals ? pctChange(totals.spend, comparisonTotals.spend) : null) : undefined,
      deltaPolarity: "neutral",
      sparkline: sparklineFor(dailyFiltered, "spend"),
      tooltip: "Soma do investimento de todas as campanhas que atendem aos filtros ativos. Investir mais não é, por si só, um resultado positivo ou negativo.",
    },
    {
      id: "impressions",
      label: "Impressões",
      value: formatInteger(totals.impressions),
      delta: compare && !isPending ? (comparisonTotals ? pctChange(totals.impressions, comparisonTotals.impressions) : null) : undefined,
      deltaPolarity: "neutral",
      sparkline: sparklineFor(dailyFiltered, "impressions"),
      tooltip: "Total de impressões (exibições do anúncio) somadas entre as campanhas filtradas.",
    },
    {
      id: "clicks",
      label: "Cliques",
      value: formatInteger(totals.clicks),
      delta: compare && !isPending ? (comparisonTotals ? pctChange(totals.clicks, comparisonTotals.clicks) : null) : undefined,
      deltaPolarity: "higher-better",
      sparkline: sparklineFor(dailyFiltered, "clicks"),
      tooltip: googleInView
        ? "Meta: campo “clicks”, todo tipo de clique no anúncio. Google Ads: cliques no anúncio. Somados entre as plataformas filtradas."
        : "Campo “clicks” da Meta: todo tipo de clique no anúncio, não apenas cliques no link de destino.",
    },
    {
      id: "linkClicks",
      label: "Cliques no link",
      value: formatInteger(totals.linkClicks),
      delta: compare && !isPending ? (comparisonTotals ? pctChange(totals.linkClicks, comparisonTotals.linkClicks) : null) : undefined,
      deltaPolarity: "higher-better",
      sparkline: sparklineFor(dailyFiltered, "linkClicks"),
      tooltip: googleInView
        ? "Meta: campo inline_link_clicks, cliques que levam ao destino. Google Ads: todo clique no anúncio leva ao destino, então entra aqui inteiro. Não é o mesmo que uma conversa ou conversão."
        : "Campo inline_link_clicks da Meta: cliques que levam ao destino do anúncio. Não é o mesmo que uma conversa iniciada — veja o indicador “Conversa iniciada” para isso.",
    },
    {
      id: "conversations",
      label: googleInView ? "Conversa iniciada (Meta)" : "Conversa iniciada",
      value: totals.conversations === null ? "Não disponível" : formatInteger(totals.conversations),
      unavailableReason:
        totals.conversations === null
          ? "Nenhuma campanha filtrada reporta esta métrica (objetivo sem suporte a conversas por mensagem, ou destino incompatível)."
          : undefined,
      delta:
        compare && !isPending && totals.conversations !== null
          ? comparisonTotals
            ? comparisonTotals.conversations === null
              ? null
              : pctChange(totals.conversations, comparisonTotals.conversations)
            : null
          : undefined,
      deltaPolarity: "higher-better",
      sparkline: sparklineFor(dailyFiltered, "conversations"),
      tooltip:
        "Campo actions da Meta, action_type onsite_conversion.messaging_conversation_started_7d (atribuição de 7 dias após clique): conversas por mensagem efetivamente iniciadas. Disponível apenas para campanhas com objetivo de mensagens; “Não disponível” não significa zero.",
    },
    {
      id: "costPerConversation",
      label: googleInView ? "Custo/Conversa (Meta)" : "Custo/Conversa",
      value: totalCostPerConversation === null ? "—" : formatCurrencyBRL(totalCostPerConversation),
      unavailableReason:
        totalCostPerConversation === null
          ? totals.conversations === null
            ? "Conversa iniciada não disponível para os filtros atuais"
            : "Sem conversas iniciadas no período"
          : undefined,
      delta:
        compare && !isPending && totalCostPerConversation !== null
          ? comparisonTotals
            ? (() => {
                const prev = comparisonMetaTotals ? costPerConversation(comparisonMetaTotals) : null;
                return prev === null ? null : pctChange(totalCostPerConversation, prev);
              })()
            : null
          : undefined,
      deltaPolarity: "lower-better",
      sparkline: sparklineFor(metaDailyFiltered, "costPerConversation"),
      tooltip:
        "Custo por conversa iniciada = investimento total ÷ total de conversas iniciadas válidas (onsite_conversion.messaging_conversation_started_7d), usando apenas o investimento do mesmo escopo filtrado.",
    },
    // Formulários preenchidos, apart from the conversations (asked by Vitor, dez/2026) — objective-groups.ts, campaignForms.
    {
      id: "forms",
      label: googleInView ? "Formulários preenchidos (Meta)" : "Formulários preenchidos",
      value: totals.forms === null || totals.forms === undefined ? "Não disponível" : formatInteger(totals.forms),
      unavailableReason:
        totals.forms === null || totals.forms === undefined ? "Nenhuma campanha filtrada traz formulário (campanhas de mensagens contam conversas, não formulários)." : undefined,
      delta:
        compare && !isPending && totals.forms != null
          ? comparisonTotals
            ? comparisonTotals.forms == null
              ? null
              : pctChange(totals.forms, comparisonTotals.forms)
            : null
          : undefined,
      deltaPolarity: "higher-better",
      tooltip:
        "Formulários preenchidos: nas campanhas de geração de leads, o “Resultado” do Gerenciador de Anúncios (formulário da própria Meta ou do site, pelo evento Lead ou por uma conversão personalizada); nas demais, a ação “lead” da Meta. Campanhas de mensagens ficam de fora — o contato delas é a conversa iniciada.",
    },
    {
      id: "costPerForm",
      label: googleInView ? "Custo/Formulário (Meta)" : "Custo/Formulário",
      value: costPerForm(totals) === null ? "—" : formatCurrencyBRL(costPerForm(totals)!),
      unavailableReason:
        costPerForm(totals) === null ? (totals.forms == null ? "Formulários preenchidos não disponível para os filtros atuais" : "Sem formulários preenchidos no período") : undefined,
      delta:
        compare && !isPending && costPerForm(totals) !== null
          ? comparisonTotals
            ? (() => {
                const prev = costPerForm(comparisonTotals);
                return prev === null ? null : pctChange(costPerForm(totals)!, prev);
              })()
            : null
          : undefined,
      deltaPolarity: "lower-better",
      tooltip:
        "Custo por formulário = investimento das campanhas que trazem formulário ÷ formulários preenchidos. O investimento das campanhas de mensagens, tráfego ou alcance ao lado não entra na conta.",
    },
    {
      id: "ctr",
      label: "CTR",
      value: totalCtr === null ? "—" : formatPercent(totalCtr),
      unavailableReason: totalCtr === null ? "Sem impressões no período" : undefined,
      delta:
        compare && !isPending && totalCtr !== null
          ? comparisonTotals
            ? (() => {
                const prevCtr = ctr(comparisonTotals);
                return prevCtr === null ? null : pctChange(totalCtr, prevCtr);
              })()
            : null
          : undefined,
      deltaPolarity: "higher-better",
      sparkline: sparklineFor(dailyFiltered, "ctr"),
      tooltip: "CTR = total de cliques ÷ total de impressões × 100. Calculado sobre os totais, não pela média das taxas de cada campanha.",
    },
    {
      id: "cpc",
      label: "CPC",
      value: totalCpc === null ? "—" : formatCurrencyBRL(totalCpc),
      unavailableReason: totalCpc === null ? "Sem cliques no período" : undefined,
      delta:
        compare && !isPending && totalCpc !== null
          ? comparisonTotals
            ? (() => {
                const prevCpc = cpc(comparisonTotals);
                return prevCpc === null ? null : pctChange(totalCpc, prevCpc);
              })()
            : null
          : undefined,
      deltaPolarity: "lower-better",
      sparkline: sparklineFor(dailyFiltered, "cpc"),
      tooltip: "CPC = investimento total ÷ total de cliques.",
    },
    {
      id: "cpm",
      label: "CPM",
      value: totalCpm === null ? "—" : formatCurrencyBRL(totalCpm),
      unavailableReason: totalCpm === null ? "Sem impressões no período" : undefined,
      delta:
        compare && !isPending && totalCpm !== null
          ? comparisonTotals
            ? (() => {
                const prevCpm = cpm(comparisonTotals);
                return prevCpm === null ? null : pctChange(totalCpm, prevCpm);
              })()
            : null
          : undefined,
      deltaPolarity: "lower-better",
      sparkline: sparklineFor(dailyFiltered, "cpm"),
      tooltip: "CPM = investimento total ÷ total de impressões × 1.000.",
    },
    {
      id: "reach",
      label: googleInView ? "Alcance (Meta)" : "Alcance",
      value:
        totalReachOutcome.status === "ok" && totalReachOutcome.value !== null
          ? formatInteger(totalReachOutcome.value)
          : totalReachOutcome.status === "loading"
            ? "…"
            : "—",
      unavailableReason:
        totalReachOutcome.status === "loading"
          ? "Recalculando o alcance deduplicado para os filtros atuais…"
          : totalReachOutcome.status === "error"
            ? "Não foi possível apurar o alcance para esta combinação de filtros. O alcance consolidado da conta não é uma aproximação válida aqui."
            : undefined,
      delta:
        !isPending && compare && totalReachOutcome.status === "ok" && totalReachOutcome.value !== null
          ? comparisonReachOutcome.status === "ok" && comparisonReachOutcome.value !== null
            ? pctChange(totalReachOutcome.value, comparisonReachOutcome.value)
            : null
          : undefined,
      deltaPolarity: "neutral",
      // Each point here is that single day's own independent whole-account
      // reach value — never summed into the card's total above (which comes
      // from the separate, correctly-deduplicated whole-period fetch).
      // Plotting a trend this way can't double-count anyone; only adding two
      // days' numbers together would. Once a campaign filter has narrowed
      // the scope, the daily series is still whole-account-only and would
      // misrepresent the filtered total, so it's omitted rather than shown
      // as if it tracked the same number as the card above.
      sparkline: isReachNarrowed ? undefined : sparklineFor(dailyFiltered, "reach"),
      tooltip: isReachNarrowed
        ? "Pessoas únicas estimadas pela Meta para exatamente esta seleção de campanhas, recalculado a partir da origem para preservar a deduplicação — não é uma soma de alcances individuais. Ainda deduplicado apenas dentro de cada conta, não entre contas diferentes."
        : "Pessoas únicas estimadas pela Meta, somadas entre as contas selecionadas. É deduplicado dentro de cada conta, mas não entre contas diferentes — a mesma pessoa pode contar mais de uma vez se aparecer em mais de uma conta selecionada.",
    },
    ...(googleInView
      ? [
          {
            id: "googleConversions" as const,
            label: "Conversões (Google)",
            value: googleTotals.googleConversions == null ? "Não disponível" : formatDecimalCount(googleTotals.googleConversions),
            delta:
              compare && !isPending && googleTotals.googleConversions != null
                ? comparisonGoogleTotals && comparisonGoogleTotals.googleConversions != null
                  ? pctChange(googleTotals.googleConversions, comparisonGoogleTotals.googleConversions)
                  : null
                : undefined,
            deltaPolarity: "higher-better" as DeltaPolarity,
            sparkline: sparklineFor(aggregateDailyByDate(data.daily, new Set(googleCampaignsInView.map((c) => c.accountId))), "googleConversions"),
            tooltip:
              "Conversões do Google Ads (metrics.conversions): as ações de conversão principais configuradas em cada conta — formulário, ligação, clique no WhatsApp, compra, conforme a conta. Não são somadas às conversas da Meta, que medem outra coisa. Podem ser fracionadas quando o Google divide o crédito entre campanhas.",
          },
          {
            id: "costPerGoogleConversion" as const,
            label: "Custo/Conversão (Google)",
            value: totalCostPerGoogleConversion === null ? "—" : formatCurrencyBRL(totalCostPerGoogleConversion),
            unavailableReason: totalCostPerGoogleConversion === null ? "Sem conversões do Google no período" : undefined,
            delta:
              compare && !isPending && totalCostPerGoogleConversion !== null
                ? comparisonGoogleTotals
                  ? (() => {
                      const prev = costPerGoogleConversion(comparisonGoogleTotals);
                      return prev === null ? null : pctChange(totalCostPerGoogleConversion, prev);
                    })()
                  : null
                : undefined,
            deltaPolarity: "lower-better" as DeltaPolarity,
            tooltip: "Investimento nas campanhas do Google Ads ÷ conversões do Google Ads, no escopo filtrado. Usa só o investimento do Google.",
          },
        ]
      : []),
  ];

  // Which 4 indicators lead depends on what the filtered campaigns are
  // actually optimizing for (falls back to general delivery indicators the
  // moment objectives are mixed) — never a conversion metric presented as
  // universal. The rest stay fully visible in a smaller second row, never
  // removed, just organized by importance. Ordered by primaryKpiIds' own
  // ranking (e.g. Alcance leads for an awareness objective), not by the
  // kpis array's fixed declaration order.
  // Only Google in view: Meta-only indicators (conversations, reach) would
  // read as a zero they aren't, and "cliques no link" would just repeat
  // "cliques" — they step aside instead.
  const metaInView = metaCampaignsInView.length > 0;
  // A client (or filter) with Google campaigns and no Meta one: everything
  // that only Meta reports steps aside instead of sitting there empty. With
  // nothing on screen at all, the layout stays as it always was.
  const showMeta = metaInView || !googleInView;
  const visibleKpis = metaInView || !googleInView ? kpis : kpis.filter((k) => !META_ONLY_KPIS.has(k.id));
  const kpisById = new Map(visibleKpis.map((k) => [k.id, k]));
  const primaryOrder = primaryKpiIds(filteredCampaigns);
  const primaryKpis = primaryOrder.map((id) => kpisById.get(id)!).filter(Boolean);
  const primaryIds = new Set(primaryOrder);
  const secondaryKpis = visibleKpis.filter((k) => !primaryIds.has(k.id));

  // Conversations exist only on Meta: their line (and their cost's) reads
  // Meta's days alone, so Google's spend never inflates a Meta cost.
  const shownTrendMetric = availableTrendMetric(trendMetric, { meta: showMeta, google: googleInView });
  const metaOnlyTrend = shownTrendMetric === "conversations" || shownTrendMetric === "costPerConversation";
  const metaComparisonDailyFiltered = useMemo(
    () => (data.comparison ? aggregateDailyByDate(data.comparison.daily, metaAccountIdsInView) : null),
    [data.comparison, metaAccountIdsInView]
  );
  const trendCurrent = metaOnlyTrend ? metaDailyFiltered : dailyFiltered;
  const trendComparison = compare ? (metaOnlyTrend ? metaComparisonDailyFiltered : comparisonDailyFiltered) : null;

  const sectionLabel = SECTIONS.find((s) => s.id === section)?.label ?? "Legado Intelligence";
  const connectionState: "ok" | "partial" | "down" =
    data.accounts.length === 0 ? "down" : data.partialAccounts.length > 0 ? "partial" : "ok";

  return (
    <div className="flex min-h-screen bg-intel-ambient">
      <IntelligenceSidebar
        active={section}
        onSelect={setSection}
        isAdmin={isAdmin}
        showCrmLink={isInternal}
        mobileOpen={mobileNavOpen}
        onCloseMobile={() => setMobileNavOpen(false)}
        collapsed={sidebarCollapsed}
        onToggleCollapsed={() => setSidebarCollapsed((v) => !v)}
        hiddenSectionIds={hiddenSectionIds}
        consultant={consultant}
        clientLabel={reportClientLabel}
        isMultiClient={reportIsMultiClient}
        periodLabel={insights.periodLabel}
      />

      <div className="flex-1 min-w-0 flex flex-col overflow-x-hidden">
        <IntelligenceTopBar
          sectionLabel={sectionLabel}
          clientLabel={reportClientLabel}
          isMultiClient={reportIsMultiClient}
          accountsCount={data.accounts.length}
          lastSyncIso={data.generatedAt}
          connectionState={connectionState}
          onOpenMobileMenu={() => setMobileNavOpen(true)}
          consultant={consultant}
          periodLabel={insights.periodLabel}
          privacyMode={privacyMode}
          onTogglePrivacyMode={() => setPrivacyMode((v) => !v)}
        />

        <main
          className={`flex-1 px-4 sm:px-6 lg:px-8 py-6 max-w-[1500px] w-full mx-auto${privacyMode ? " intel-privacy" : ""}`}
        >
          {data.googleError && (
            <div className="mb-5 rounded-xl border border-amber-400/20 bg-amber-400/[0.06] px-4 py-3 text-[13px] text-amber-300" role="status">
              Os dados do Google Ads não puderam ser carregados agora — os números abaixo mostram só a Meta.
              {isInternal ? ` (${data.googleError})` : " Tente atualizar a página em instantes."}
            </div>
          )}

          {data.partialAccounts.length > 0 && (
            <div className="mb-5 rounded-xl border border-amber-400/20 bg-amber-400/[0.06] px-4 py-3 text-[13px] text-amber-300">
              {data.partialAccounts.length === 1 ? "1 conta não pôde" : `${data.partialAccounts.length} contas não puderam`}{" "}
              ser carregada(s) agora ({data.partialAccounts.map((a) => a.name).join(", ")}). Os números acima estão
              incompletos, não zerados — tente atualizar a página em instantes.
            </div>
          )}

          {error && (
            <div className="mb-5 rounded-xl border border-intel-red/25 bg-intel-red/[0.06] px-4">
              <MascotState
                pose="titan-duvida"
                alt="Titan, mascote da Legado, em dúvida após uma falha ao carregar os dados"
                tone="error"
                message={error}
                action={
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={() => refetch(period, compare)}
                      className="text-[12px] tracking-[0.06em] uppercase text-intel-red hover:brightness-125 transition-[filter] duration-200"
                    >
                      Tentar novamente
                    </button>
                    <ConsultantWhatsAppButton
                      consultant={consultant}
                      clientLabel={reportClientLabel}
                      isMultiClient={reportIsMultiClient}
                      periodLabel={insights.periodLabel}
                      screen="erro ao carregar dados"
                    />
                  </div>
                }
                className="py-5"
              />
            </div>
          )}

          {data.accounts.length === 0 ? (
            <div className="rounded-2xl border border-white/[0.08] bg-intel-surface-1 p-10 text-center max-w-xl mx-auto">
              <p className="font-sans text-lg font-semibold text-intel-text mb-2">Nenhuma conta de anúncios disponível</p>
              <p className="text-sm text-intel-text-dim leading-relaxed mb-5">
                Este acesso não está associado a nenhuma conta de anúncios ativa da Meta ou do Google Ads. Fale com o
                administrador para verificar as contas liberadas.
              </p>
              <ConsultantWhatsAppButton
                consultant={consultant}
                clientLabel={reportClientLabel}
                isMultiClient={reportIsMultiClient}
                periodLabel={insights.periodLabel}
                screen="sem contas disponíveis"
                className="mx-auto"
              />
            </div>
          ) : (
            <>
              <FilterBar
                accountOptions={accountOptions}
                accountIds={accountIds}
                onAccountIdsChange={setAccountIds}
                period={period}
                onPeriodChange={(p) => refetch(p, compare)}
                defaultPeriod={defaultPeriod}
                compare={compare}
                onCompareChange={(c) => refetch(period, c)}
                comparisonRange={data.comparison?.period ?? null}
                campaignOptions={shownCampaignOptions}
                campaignIds={shownSelection(campaignIds, shownCampaignOptions)}
                onCampaignIdsChange={(next) => setCampaignIds(mergeShown(campaignIds, shownCampaignOptions, next))}
                adSetOptions={shownAdSetOptions}
                adSetIds={shownSelection(adSetIds, shownAdSetOptions)}
                onAdSetIdsChange={(next) => setAdSetIds(mergeShown(adSetIds, shownAdSetOptions, next))}
                objectiveOptions={shownObjectiveOptions}
                objectiveIds={shownSelection(objectiveIds, shownObjectiveOptions)}
                onObjectiveIdsChange={(next) => setObjectiveIds(mergeShown(objectiveIds, shownObjectiveOptions, next))}
                statusOptions={shownStatusOptions}
                statusIds={shownSelection(statusIds, shownStatusOptions)}
                onStatusIdsChange={(next) => setStatusIds(mergeShown(statusIds, shownStatusOptions, next))}
                onClearAll={clearAllFilters}
                hiddenFilterIds={hiddenFilterIds}
                disabled={isPending}
                showPlatform={showPlatformFilter}
                platform={platform}
                onPlatformChange={setPlatformFilter}
              />

              <p className="-mt-2 mb-4 flex flex-wrap items-center gap-x-2 text-[11.5px] text-intel-text-dim" role="status" aria-label="Atualização dos números">
                <span title="Os números se atualizam sozinhos a cada 5 minutos com a tela aberta. A Meta leva alguns minutos para contar um resultado novo; o Google, algumas horas.">
                  {refreshing ? "Atualizando os números…" : updatedAt ? `Números atualizados às ${formatClock(updatedAt)}` : "Os números se atualizam sozinhos a cada 5 minutos"}
                </span>
                <button
                  type="button"
                  onClick={() => void refreshQuietly()}
                  disabled={refreshing || isPending}
                  className="text-intel-cyan hover:underline underline-offset-2 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Atualizar
                </button>
              </p>

              {filterWarning && (
                <div
                  className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-amber-400/20 bg-amber-400/[0.06] px-4 py-2.5 text-[12.5px] text-amber-300"
                  role="status"
                >
                  <span>{filterWarning}</span>
                  <button
                    type="button"
                    onClick={() => setFilterWarning(null)}
                    aria-label="Dispensar aviso"
                    className="shrink-0 text-amber-300/70 hover:text-amber-300 transition-colors duration-200"
                  >
                    ×
                  </button>
                </div>
              )}

              {isPending && (
                <div className="mb-4 flex items-center gap-2 text-[12.5px] text-intel-text-dim" role="status" aria-live="polite">
                  <svg className="h-3.5 w-3.5 animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2.5" />
                    <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
                  </svg>
                  Atualizando dados do período selecionado...
                </div>
              )}

              <div className={`transition-opacity duration-200 ${isPending ? "opacity-60" : "opacity-100"}`}>
                {section === "overview" && (
                  <div className="space-y-5">
                    <m.div custom={0} initial="hidden" animate="visible" variants={fadeUp}>
                      <IntelligenceBanner />
                    </m.div>

                    {dbConfigured && (
                      <m.div custom={0.5} initial="hidden" animate="visible" variants={fadeUp}>
                        <BudgetCard accountIds={accountIds} isAdmin={isAdmin} />
                      </m.div>
                    )}

                    <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                      {primaryKpis.map((kpi, i) => (
                        <m.div key={kpi.label} custom={i} initial="hidden" animate="visible" variants={fadeUp}>
                          <KpiCard {...kpi} size="primary" />
                        </m.div>
                      ))}
                    </div>

                    <div>
                      <p className="text-[10.5px] tracking-[0.12em] uppercase text-intel-text-dim mb-2.5">
                        Outros indicadores
                      </p>
                      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                        {secondaryKpis.map((kpi, i) => (
                          <m.div key={kpi.label} custom={i + 4} initial="hidden" animate="visible" variants={fadeUp}>
                            <KpiCard {...kpi} size="secondary" />
                          </m.div>
                        ))}
                      </div>
                    </div>

                    {metaInView && googleInView && (
                      <m.div custom={6.2} initial="hidden" animate="visible" variants={fadeUp}>
                        <PlatformSplit meta={metaTotals} google={googleTotals} />
                      </m.div>
                    )}

                    {resultsByObjective.length > 0 && (
                      <m.div custom={6.5} initial="hidden" animate="visible" variants={fadeUp}>
                        <p className="text-[10.5px] tracking-[0.12em] uppercase text-intel-text-dim mb-2.5">
                          Resultados por objetivo
                        </p>
                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                          {resultsByObjective.map((r) => (
                            <div
                              key={r.group}
                              role="group"
                              aria-label={`Objetivo: ${OBJECTIVE_GROUP_INFO[r.group].label}`}
                              className="rounded-xl border border-white/[0.07] bg-intel-surface-1 px-4 py-3.5"
                            >
                              <p className="text-[10px] tracking-[0.08em] uppercase text-intel-text-dim mb-1.5">{OBJECTIVE_GROUP_INFO[r.group].label}</p>
                              <p className="text-[18px] font-semibold text-intel-text tabular-nums">{r.value === null ? "Não disponível" : resultPhrase(r)}</p>
                              <p className="mt-0.5 text-[12px] text-intel-text-dim tabular-nums">
                                {r.costPerResult === null
                                  ? `${formatCurrencyBRL(r.spend)} investidos`
                                  : r.group === "awareness"
                                    ? `${formatCurrencyBRL(r.costPerResult)} por mil pessoas`
                                    : `${formatCurrencyBRL(r.costPerResult)} cada`}
                              </p>
                            </div>
                          ))}
                        </div>
                      </m.div>
                    )}

                    {googleInView && (
                      <m.div custom={6.8} initial="hidden" animate="visible" variants={fadeUp}>
                        <GoogleTopTerms accountIds={googleAccountIdsInView} campaignIds={googleCampaignIdsInView} range={data.resolvedRange} />
                      </m.div>
                    )}

                    <div
                      className={
                        hiddenSectionIds.has("insights") || !showMeta
                          ? "grid grid-cols-1 gap-4"
                          : "grid grid-cols-1 lg:grid-cols-[1fr_360px] gap-4 items-stretch"
                      }
                    >
                      <m.div custom={7} initial="hidden" animate="visible" variants={fadeUp}>
                        <TrendChart
                          current={trendCurrent}
                          comparison={trendComparison}
                          metric={shownTrendMetric}
                          onMetricChange={setTrendMetric}
                          platforms={{ meta: showMeta, google: googleInView }}
                        />
                      </m.div>
                      {!hiddenSectionIds.has("insights") && showMeta && (
                        <m.div custom={8} initial="hidden" animate="visible" variants={fadeUp}>
                          <StrategicInsightsCompact
                            insights={insights}
                            onViewAll={() => goToSection("insights")}
                            onShowFlaggedCampaigns={showFlaggedCampaigns}
                            isProcessing={isPending}
                          />
                        </m.div>
                      )}
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                      <m.div custom={9} initial="hidden" animate="visible" variants={fadeUp}>
                        <SpendDistributionChart
                          campaigns={filteredCampaigns}
                          focusedCampaignId={campaignIds.size === 1 ? [...campaignIds][0] : null}
                          onFocusCampaign={focusCampaign}
                        />
                      </m.div>
                      <m.div custom={10} initial="hidden" animate="visible" variants={fadeUp}>
                        <RankingChart campaigns={filteredCampaigns} />
                      </m.div>
                    </div>

                    {showMeta && (
                      <>
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                      <m.div custom={11} initial="hidden" animate="visible" variants={fadeUp}>
                        <BreakdownAnalysis
                          title={googleInView ? "Público por idade (Meta)" : "Público por idade"}
                          bucketColumnLabel="Idade"
                          segments={filteredAudience}
                          bucketKey={(s) => s.age}
                          order={AGE_ORDER}
                        />
                      </m.div>
                      <m.div custom={12} initial="hidden" animate="visible" variants={fadeUp}>
                        <BreakdownAnalysis
                          title={googleInView ? "Público por gênero (Meta)" : "Público por gênero"}
                          bucketColumnLabel="Gênero"
                          segments={filteredAudience}
                          bucketKey={(s) => s.gender}
                          bucketLabel={(k) => GENDER_LABEL[k] ?? k}
                          order={GENDER_ORDER}
                        />
                      </m.div>
                    </div>

                    <m.div custom={13} initial="hidden" animate="visible" variants={fadeUp}>
                      <BreakdownAnalysis
                        title={googleInView ? "Público por região (Meta)" : "Público por região"}
                        bucketColumnLabel="Região"
                        segments={filteredRegions}
                        bucketKey={(s) => s.region}
                        defaultRankMetric="reach"
                      />
                    </m.div>

                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                      <m.div custom={14} initial="hidden" animate="visible" variants={fadeUp}>
                        <BreakdownAnalysis
                          title={googleInView ? "Distribuição por plataforma (Meta)" : "Distribuição por plataforma"}
                          bucketColumnLabel="Plataforma"
                          segments={filteredPlatforms}
                          bucketKey={(s) => s.platform}
                          bucketLabel={(k) => PLATFORM_LABEL[k] ?? k}
                        />
                      </m.div>
                      <m.div custom={15} initial="hidden" animate="visible" variants={fadeUp}>
                        <BreakdownAnalysis
                          title={googleInView ? "Distribuição por dispositivo (Meta)" : "Distribuição por dispositivo"}
                          bucketColumnLabel="Dispositivo"
                          segments={filteredDevices}
                          bucketKey={(s) => s.device}
                          bucketLabel={(k) => DEVICE_LABEL[k] ?? k}
                        />
                      </m.div>
                    </div>

                    <m.div custom={18} initial="hidden" animate="visible" variants={fadeUp}>
                      <TopHoursTable segments={filteredHours} />
                    </m.div>
                      </>
                    )}

                    {googleBreakdownsInView && (
                      <m.div custom={19} initial="hidden" animate="visible" variants={fadeUp}>
                        <GoogleBreakdowns breakdowns={googleBreakdownsInView} />
                      </m.div>
                    )}
                  </div>
                )}

                {section === "campaigns" && !hiddenSectionIds.has("campaigns") && (
                  <div className="space-y-5">
                    <MascotTabBanner
                      pose="titan-conquista"
                      alt="Titan, mascote da Legado, comemorando o desempenho das campanhas"
                      title="Campanhas"
                      description="Desempenho detalhado por campanha e conjunto de anúncios."
                    />
                    <CampaignsTable
                      campaigns={filteredCampaigns}
                      adSets={filteredAdSets}
                      ads={filteredAds}
                      comparisonByCampaignId={comparisonByCampaignId}
                      hiddenColumnIds={hiddenColumnIds}
                      range={data.resolvedRange}
                    />
                    {showMeta && (
                      <>
                        <RankedEntityTable title="Conjuntos" nameLabel="Conjunto" rows={adSetRows} csvFilePrefix="conjuntos" />
                        <RankedEntityTable title="Melhores anúncios" nameLabel="Anúncio" rows={adRows} csvFilePrefix="anuncios" />
                      </>
                    )}
                  </div>
                )}

                {section === "insights" && !hiddenSectionIds.has("insights") && (
                  <div className="space-y-5">
                    <MascotTabBanner
                      pose="legacy-conquista"
                      alt="Legacy, mascote da Legado, ao lado das análises estratégicas"
                      title="Análises estratégicas"
                      description="Leituras automáticas por regras estatísticas — trate como hipóteses a validar."
                    />
                    {showMeta ? (
                      <StrategicInsightsPanel
                        insights={insights}
                        onShowFlaggedCampaigns={showFlaggedCampaigns}
                        isProcessing={isPending}
                      />
                    ) : (
                      <p className="rounded-2xl border border-white/[0.07] bg-intel-surface-1 p-5 text-[13px] text-intel-text-dim">
                        As análises estratégicas leem as campanhas da Meta, e não há campanha da Meta neste filtro. Os números do Google Ads estão na
                        Visão geral e em Campanhas.
                      </p>
                    )}
                  </div>
                )}

                {section === "reports" && !hiddenSectionIds.has("reports") && (
                  <div className="space-y-5">
                    <MascotTabBanner
                      pose="titan-relatorio"
                      alt="Titan, mascote da Legado, apresentando os relatórios"
                      title="Relatórios"
                      description="Baixe o relatório em PDF ou exporte os dados em CSV."
                    />
                    <ReportsPanel
                      campaigns={filteredCampaigns}
                      periodLabel={insights.periodLabel}
                      clientLabel={reportClientLabel}
                      isMultiClient={reportIsMultiClient}
                      isAdmin={isAdmin}
                      dbConfigured={dbConfigured}
                      reportSettings={reportSettings}
                      internalIndicatorIds={internalIndicatorIds}
                      hiddenIndicatorIds={new Set<ReportIndicatorId>(clientPermissions?.hiddenColumns ?? [])}
                      period={period}
                      resolvedRange={data.resolvedRange}
                      comparisonRange={data.comparison?.period ?? null}
                      compare={compare}
                      reachPending={reachPending}
                      accountIds={accountIds}
                      accountOptions={accountOptions}
                      campaignIds={campaignIds}
                      campaignOptions={campaignOptions}
                      adSetIds={adSetIds}
                      adSetOptions={adSetOptions}
                      objectiveIds={objectiveIds}
                      objectiveOptions={objectiveOptions}
                      statusIds={statusIds}
                      statusOptions={statusOptions}
                      platform={platform}
                      showPlatform={showPlatformFilter}
                    />
                  </div>
                )}

                {section === "integrations" && !hiddenSectionIds.has("integrations") && (
                  <div className="space-y-5">
                    <MascotTabBanner
                      pose="legacy-ola"
                      alt="Legacy, mascote da Legado, acenando nas integrações"
                      title="Integrações"
                      description="Status das integrações com o Meta Ads, o Google Ads e configurações da conta."
                    />
                    <IntegrationsPanel
                      accountsCount={data.accounts.length}
                      partialAccountsCount={data.partialAccounts.length}
                      generatedAt={data.generatedAt}
                      dbConfigured={dbConfigured}
                      isInternal={isInternal}
                      googleAdsConfigured={googleAdsConfigured}
                    />
                  </div>
                )}
              </div>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
