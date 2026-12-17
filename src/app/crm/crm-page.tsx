import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { sessionScopeFromCookieStore } from "@/lib/auth-context";
import { DbConfigError } from "@/lib/db";
import { listQuickReplies, listTeam, listUnreadContacts } from "@/lib/crm";
import { listBoardDeals } from "@/lib/crm-deals";
import { listTasks } from "@/lib/crm-tasks";
import { getCatalog } from "@/lib/crm-options";
import { isWhatsAppConfigured } from "@/lib/whatsapp";
import { conversationsOf, crmSessionFor, maskConversations, needsTotpSetup, visibleTo, type CrmSession } from "@/lib/crm-access";
import CrmApp from "@/components/crm/CrmApp";
import { CRM_SIDEBAR_COOKIE, CRM_THEME_COOKIE, parseCrmTheme } from "@/components/crm/crm-theme";

async function loadBoard(session: CrmSession) {
  const mine = visibleTo(session);
  const [allDeals, tasks, inbox, team, quickReplies, catalog] = await Promise.all([
    // Only the Atendimento: no funnel on the page (its routes are closed too).
    session.caps.useCentral ? listBoardDeals(mine) : Promise.resolve([]),
    listTasks({ status: "pending", owner: "all", visibleTo: mine }),
    listUnreadContacts(conversationsOf(session)),
    listTeam(),
    listQuickReplies(),
    getCatalog(),
  ]);
  const deals = await maskConversations(session, allDeals);
  return { deals, tasks, inbox, team, quickReplies, catalog };
}

/**
 * The CRM page. `initialView` "atendimento": /crm/atendimento/ (asked by Vitor,
 * dez/2026) — the Atendimento at its own address, to keep it open in a browser
 * tab of its own beside the Central. `from`: where the login sends back to.
 */
export async function renderCrmPage(initialView?: "atendimento", from = "/crm/") {
  const scope = await sessionScopeFromCookieStore();
  if (!scope) redirect(`/intelligence/login/?from=${from}`);
  if (scope.mustChangePassword) redirect("/intelligence/trocar-senha/");
  // Internal team only — a client login goes back to its own dashboard.
  if (scope.kind !== "staff") redirect("/intelligence/");

  let loaded: Awaited<ReturnType<typeof loadBoard>> | null = null;
  let session: CrmSession | null = null;
  let loadError: unknown = null;
  let totpPending = false;
  try {
    session = await crmSessionFor(scope.userId, scope.userName, scope.role);
    if (session) [loaded, totpPending] = await Promise.all([loadBoard(session), needsTotpSetup(session)]);
  } catch (err) {
    loadError = err;
  }

  if (!loadError && !session) {
    return (
      <main className="min-h-screen flex items-center justify-center px-6">
        <div className="rounded-2xl border border-crm-line bg-crm-card shadow-[var(--crm-shadow)] p-8 max-w-md">
          <p className="font-sans text-lg font-semibold text-crm-text mb-2">Sem acesso ao CRM</p>
          <p className="text-sm text-crm-dim leading-relaxed mb-5">
            Seu perfil não tem acesso ao CRM. Se precisar usar, peça a um administrador para liberar em CRM → Usuários e permissões.
          </p>
          <Link href="/intelligence/" className="text-[13px] font-semibold text-crm-accent hover:opacity-80">
            ← Voltar ao Intelligence
          </Link>
        </div>
      </main>
    );
  }

  if (loaded && session) {
    const cookieStore = await cookies();
    const theme = parseCrmTheme(cookieStore.get(CRM_THEME_COOKIE)?.value);
    const sidebarCollapsed = cookieStore.get(CRM_SIDEBAR_COOKIE)?.value === "collapsed";
    return (
      <CrmApp
        initialDeals={loaded.deals}
        initialTasks={loaded.tasks}
        initialInbox={loaded.inbox}
        team={loaded.team}
        initialQuickReplies={loaded.quickReplies}
        whatsappConfigured={isWhatsAppConfigured()}
        templatesConfigured={Boolean(process.env.WHATSAPP_BUSINESS_ACCOUNT_ID)}
        currentUserId={scope.userId}
        currentUserName={scope.userName}
        initialTheme={theme}
        initialSidebarCollapsed={sidebarCollapsed}
        role={session.role}
        caps={session.caps}
        totpPending={totpPending}
        // A CRM-only login (no companies in the Intelligence) has nothing to go back to there.
        showIntelligenceLink={scope.role === "administrador_geral" || scope.accountIds.length > 0}
        initialCatalog={loaded.catalog}
        initialView={initialView}
      />
    );
  }

  if (!(loadError instanceof DbConfigError)) console.error("[crm] failed to load", loadError);
  return (
    <main className="min-h-screen flex items-center justify-center px-6">
      <div className="rounded-2xl border border-crm-line bg-crm-card shadow-[var(--crm-shadow)] p-8 max-w-md">
        <p className="font-sans text-lg font-semibold text-crm-text mb-2">Não foi possível abrir o CRM</p>
        <p className="text-sm text-crm-dim leading-relaxed mb-5">
          {loadError instanceof DbConfigError
            ? "O banco de dados ainda não está conectado a este projeto."
            : "Falha ao carregar os contatos. Tente atualizar a página em instantes."}
        </p>
        <Link href="/intelligence/" className="text-[13px] font-semibold text-crm-accent hover:opacity-80">
          ← Voltar ao Intelligence
        </Link>
      </div>
    </main>
  );
}
