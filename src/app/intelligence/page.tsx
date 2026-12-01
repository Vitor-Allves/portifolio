import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { sessionScopeFromCookieStore } from "@/lib/auth-context";
import { isFullAdmin, resolveAllowedAccountIds, STAFF_ROLE_LABELS } from "@/lib/session-scope";
import { getDashboardData, MetaConfigError, MetaApiError, type Period } from "@/lib/meta-ads";
import { isGoogleAdsConfigured } from "@/lib/google-ads";
import { isGoogleAccountId } from "@/lib/google-ads-types";
import { getClientConsultantInfo } from "@/lib/client-access";
import { resolveReportSettings, type ReportSettingsRoleKind } from "@/lib/client-permissions";
import { listInternalIndicatorIds } from "@/lib/internal-indicators";
import { DbConfigError } from "@/lib/db";
import { crmSessionFor } from "@/lib/crm-access";
import Dashboard from "@/components/analise/Dashboard";
import NotConfigured from "@/components/analise/NotConfigured";

export const metadata: Metadata = {
  title: "Intelligence · Legado",
  robots: { index: false, follow: false },
};

// This page fetches every selected account's campaigns/insights from the
// Meta Graph API synchronously before rendering — inherently variable
// latency that grows with the number of linked accounts, and was hitting
// the platform's default 10s function budget as 504s in production
// (GET /analise/, "Task timed out after 10 seconds"). Raised here rather
// than optimizing the fetch itself: the account fan-out is already fully
// parallelized (Promise.allSettled per account in meta-ads.ts), so the
// remaining latency is Meta's own response time, not something this code
// controls.
export const maxDuration = 60;

const DEFAULT_PERIOD: Period = { kind: "preset", preset: "last_30d" };

export default async function AnalisePage() {
  // Defense in depth: middleware already gates this route, but a page-level
  // check — the authoritative, DB-backed one — keeps it safe even if the
  // middleware matcher is ever changed, and is what actually enforces
  // role/company/permission changes on every load.
  const scope = await sessionScopeFromCookieStore();
  if (!scope) {
    redirect("/intelligence/login/");
  }
  if (scope.mustChangePassword) {
    redirect("/intelligence/trocar-senha/");
  }
  // A CRM-only login (Analista with no companies, created in the CRM) has
  // nothing to see here: it works in the CRM.
  if (scope.kind === "staff" && scope.role === "analista" && scope.accountIds.length === 0) {
    const crm = await crmSessionFor(scope.userId, scope.userName, scope.role).catch(() => null);
    if (crm) redirect("/crm/");
  }

  const allowedAccountIds = resolveAllowedAccountIds(scope) ?? undefined;
  const clientPermissions = scope.permissions;
  // The Google Ads section only exists for a viewer who can actually see a
  // Google account: a full admin (every account) or anyone with a "gads_"
  // id among their authorized accounts.
  const googleAdsConfigured = isGoogleAdsConfigured();
  const googleAdsEnabled =
    googleAdsConfigured && (allowedAccountIds === undefined || allowedAccountIds.some(isGoogleAccountId));
  // Internal Legado viewer — distinct from isFullAdmin, which gates the
  // admin panel specifically. Used only to decide how much technical/infra
  // detail a viewer is shown, never data access.
  const isInternal = scope.kind === "staff";
  const viewerLabel = scope.kind === "client" ? scope.label : `${scope.userName} · ${STAFF_ROLE_LABELS[scope.role]}`;
  const dbConfigured = Boolean(process.env.DATABASE_URL || process.env.POSTGRES_URL);

  const roleKind: ReportSettingsRoleKind = scope.kind === "client" ? "client" : scope.role;
  const reportSettings = resolveReportSettings(scope.permissions, roleKind);
  const internalIndicatorIds = dbConfigured
    ? await listInternalIndicatorIds().catch((err) => {
        if (!(err instanceof DbConfigError)) console.error("[analise] failed to load internal indicator ids", err);
        return [];
      })
    : [];

  // Only a client session has exactly one company's consultant to resolve —
  // an internal/admin viewer sees the button too, but it always falls back
  // to Legado's own general number (see ConsultantWhatsAppButton).
  const consultant =
    scope.kind === "client" && dbConfigured
      ? await getClientConsultantInfo(scope.clientAccessId).catch(() => null)
      : null;

  let data: Awaited<ReturnType<typeof getDashboardData>> | null = null;
  let loadError: unknown = null;
  try {
    data = await getDashboardData(DEFAULT_PERIOD, allowedAccountIds);
  } catch (err) {
    console.error("[analise] failed to load dashboard data", err);
    loadError = err;
  }

  if (!data) {
    return (
      <main className="min-h-screen bg-ice-50">
        <NotConfigured
          reason={loadError instanceof MetaConfigError ? "config" : "api"}
          detail={loadError instanceof MetaApiError ? loadError.message : undefined}
          isInternal={isInternal}
        />
      </main>
    );
  }

  return (
    <Dashboard
      initialData={data}
      isAdmin={isFullAdmin(scope)}
      isInternal={isInternal}
      clientLabel={viewerLabel}
      clientPermissions={clientPermissions}
      dbConfigured={dbConfigured}
      consultant={consultant}
      reportSettings={reportSettings}
      internalIndicatorIds={internalIndicatorIds}
      googleAdsConfigured={googleAdsConfigured}
      googleAdsEnabled={googleAdsEnabled}
    />
  );
}
