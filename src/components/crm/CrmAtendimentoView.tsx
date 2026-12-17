"use client";

import { useEffect, useState, type ReactNode } from "react";
import type { CrmConversation, CrmTeamLoad } from "@/lib/crm-types";
import { CRM_FILTER, CRM_INPUT, CRM_SEGMENT_TRACK, crmSegment } from "./crm-styles";
import { ConversationRow } from "./CrmConversationsView";
import { Mascot } from "./crm-brand";

const PAGE = 60;
const MAX_ROWS = 200;

type Tab = "mine" | "queue" | "team";

/** The list's order (Vitor, dez/2026: with 500 in the Fila, who waits longest comes first). */
const SORTS = [
  { id: "recent", label: "Mais recentes" },
  { id: "waiting_long", label: "Esperando há mais tempo" },
  { id: "waiting_short", label: "Esperando há menos tempo" },
  { id: "contact_long", label: "Sem resposta do contato há mais tempo" },
  { id: "name_asc", label: "Nome de A a Z" },
  { id: "name_desc", label: "Nome de Z a A" },
] as const;
type Sort = (typeof SORTS)[number]["id"];

/** Which conversations the list shows. */
const SHOWS = [
  { id: "all", label: "Todas", params: {} },
  { id: "waiting", label: "Esperando nossa resposta", params: { waiting: "1" } },
  { id: "waiting10", label: "Esperando há mais de 10 min", params: { waiting_min: "10" } },
  { id: "waiting60", label: "Esperando há mais de 1 hora", params: { waiting_min: "60" } },
  { id: "waiting1440", label: "Esperando há mais de 24 horas", params: { waiting_min: "1440" } },
  { id: "awaiting", label: "Aguardando o contato responder", params: { awaiting: "1" } },
  { id: "unread", label: "Não lidas", params: { unread: "1" } },
] as const;
type Show = (typeof SHOWS)[number]["id"];
type Result = { key: string; rows: CrmConversation[]; hasMore: boolean; counts: { mineUnread: number; queue: number }; team: CrmTeamLoad[] | null };

/**
 * Atendimento (dez/2026): where the team answers the contacts. On the left,
 * "Meus" (the conversations this person attends or whose lead is theirs) and
 * the "Fila" (someone wrote and nobody has the lead nor attends it: anyone
 * takes it with Assumir); on the right, the whole conversation. The Central
 * only follows conversations; answering happens here.
 *
 * "Equipe" (asked by Vitor, dez/2026), for who sees every conversation: what
 * the others are attending, each person's numbers on top. Opening one only
 * follows it (it stays unread for whoever attends); "Responder" takes it over.
 */
export default function CrmAtendimentoView({
  version,
  now,
  currentUserId,
  selectedId,
  onOpen,
  panel,
  whatsappConfigured,
  canSeeTeam,
}: {
  version: number;
  now: number;
  currentUserId: string;
  selectedId: string | null;
  /** `follow`: opened from Equipe — only follow it, don't take it. */
  onOpen: (contactId: string, follow: boolean) => void;
  /** Sees every conversation (Administrador, Gestor): the Equipe tab. */
  canSeeTeam: boolean;
  /** The open conversation, beside the list on wide screens. */
  panel: ReactNode;
  whatsappConfigured: boolean;
}) {
  const [tab, setTab] = useState<Tab>("mine");
  /** Equipe: only this person's conversations (null = everyone's). */
  const [person, setPerson] = useState<string | null>(null);
  const [team, setTeam] = useState<CrmTeamLoad[] | null>(null);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [sort, setSort] = useState<Sort>("recent");
  const [show, setShow] = useState<Show>("all");
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 250);
    return () => clearTimeout(t);
  }, [search]);

  const key = JSON.stringify([tab, query, tab === "team" ? person : null, sort, show]);
  useEffect(() => {
    let cancelled = false;
    const qs = new URLSearchParams({ scope: tab, limit: String(limit), counts: "1", ...SHOWS.find((x) => x.id === show)!.params });
    if (sort !== "recent") qs.set("sort", sort);
    if (query) qs.set("q", query);
    if (tab === "team" && person) qs.set("person", person);
    fetch(`/api/crm/conversations/?${qs}`)
      .then(async (res) => {
        if (!res.ok) throw new Error("fetch failed");
        const data = (await res.json()) as { rows: CrmConversation[]; next: string | null; counts: Result["counts"]; team?: CrmTeamLoad[] };
        if (!cancelled) {
          setResult({ key, rows: data.rows, hasMore: Boolean(data.next), counts: data.counts, team: data.team ?? null });
          // The people's numbers stay on screen while another person's list loads.
          if (data.team) setTeam(data.team);
          setError(false);
        }
      })
      .catch(() => !cancelled && setError(true));
    return () => {
      cancelled = true;
    };
  }, [key, tab, query, person, limit, version, sort, show]);

  const rows = result?.rows ?? [];
  const loading = !result || result.key !== key;
  const counts = result?.counts;
  const teamTotal = team?.reduce((n, p) => n + p.total, 0) ?? 0;
  const teamWaiting = team?.reduce((n, p) => n + p.waiting, 0) ?? 0;
  /** No conversation open (on a wide screen): the list takes the whole width. */
  const wide = !panel;
  const filtered = show !== "all";

  return (
    <section aria-label="Tela de atendimento" className="space-y-3">
      {!whatsappConfigured && (
        <p className="text-[12.5px] text-crm-dim max-w-3xl">O WhatsApp ainda não está conectado ao CRM: as conversas aparecem aqui assim que o número for ligado.</p>
      )}
      <div
        className={`grid grid-cols-1 ${
          wide ? "" : "lg:grid-cols-[minmax(260px,320px)_minmax(0,1fr)] 2xl:grid-cols-[minmax(300px,360px)_minmax(0,1fr)]"
        } rounded-2xl border border-crm-line bg-crm-card shadow-[var(--crm-shadow)] overflow-hidden h-[calc(100dvh-8.5rem)] min-h-[560px]`}
      >
        <div className={`flex flex-col min-h-0 min-w-0 ${wide ? "" : "lg:border-r lg:border-crm-line"}`}>
          <div className={`p-3 border-b border-crm-line ${wide ? "lg:grid lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)] lg:gap-x-4 lg:items-start space-y-2 lg:space-y-0" : "space-y-2"}`}>
            <div className="space-y-2 min-w-0">
            <div className={`${CRM_SEGMENT_TRACK} w-full [&>button]:flex-1`} role="group" aria-label="Lista">
              <button type="button" aria-pressed={tab === "mine"} onClick={() => (setTab("mine"), setLimit(PAGE))} className={crmSegment(tab === "mine")}>
                Meus{counts && counts.mineUnread > 0 ? ` · ${counts.mineUnread}` : ""}
              </button>
              <button
                type="button"
                aria-pressed={tab === "queue"}
                onClick={() => (setTab("queue"), setLimit(PAGE))}
                title="Quem escreveu e ainda não tem responsável nem ninguém atendendo"
                className={crmSegment(tab === "queue")}
              >
                Fila{counts && counts.queue > 0 ? ` · ${counts.queue}` : ""}
              </button>
              {canSeeTeam && (
                <button
                  type="button"
                  aria-pressed={tab === "team"}
                  onClick={() => (setTab("team"), setLimit(PAGE))}
                  title="O que os outros estão atendendo agora"
                  className={crmSegment(tab === "team")}
                >
                  Equipe
                </button>
              )}
            </div>
            {tab === "team" && team && (
              <div role="group" aria-label="Atendimentos por pessoa" className="flex flex-wrap gap-1.5">
                <TeamChip active={person === null} onClick={() => (setPerson(null), setLimit(PAGE))} label="Todos" total={teamTotal} waiting={teamWaiting} />
                {team.map((p) => (
                  <TeamChip
                    key={p.userId}
                    active={person === p.userId}
                    onClick={() => (setPerson(p.userId), setLimit(PAGE))}
                    label={p.name.split(" ")[0]}
                    title={p.name}
                    total={p.total}
                    waiting={p.waiting}
                    since={p.oldestWaitAt}
                    now={now}
                  />
                ))}
              </div>
            )}
            <input
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setLimit(PAGE);
              }}
              placeholder="Buscar nome, empresa ou telefone"
              aria-label="Buscar no atendimento"
              className={`${CRM_INPUT} !rounded-full !py-1.5`}
            />
            </div>
            <div className={`flex flex-wrap items-center gap-2 min-w-0 ${wide ? "lg:justify-end" : ""}`}>
              <label className={`flex items-center gap-1.5 text-[11.5px] text-crm-dim min-w-0 ${wide ? "flex-1 lg:flex-none" : "w-full"}`}>
                <span className="shrink-0 w-12">Ordenar</span>
                <select
                  value={sort}
                  onChange={(e) => (setSort(e.target.value as Sort), setLimit(PAGE))}
                  aria-label="Ordenar conversas"
                  className={`${CRM_FILTER} !py-1 !text-[12px] min-w-0 flex-1 ${wide ? "lg:flex-none" : "!w-full"}`}
                >
                  {SORTS.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className={`flex items-center gap-1.5 text-[11.5px] text-crm-dim min-w-0 ${wide ? "flex-1 lg:flex-none" : "w-full"}`}>
                <span className="shrink-0 w-12">Mostrar</span>
                <select
                  value={show}
                  onChange={(e) => (setShow(e.target.value as Show), setLimit(PAGE))}
                  aria-label="Mostrar conversas"
                  className={`${CRM_FILTER} !py-1 !text-[12px] min-w-0 flex-1 ${wide ? "lg:flex-none" : "!w-full"} ${filtered ? "!border-crm-accent !text-crm-text" : ""}`}
                >
                  {SHOWS.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>
          <div className={`flex-1 min-h-0 overflow-y-auto transition-opacity ${loading && result ? "opacity-60" : ""}`}>
            {error && !result ? (
              <p className="p-4 text-[12.5px] text-crm-red">Não foi possível carregar as conversas agora.</p>
            ) : !result ? (
              <p className="p-4 text-[12.5px] text-crm-dim">Carregando conversas...</p>
            ) : rows.length === 0 ? (
              <div className="flex flex-col items-center text-center gap-2 px-6 py-10">
                <Mascot name={query || filtered ? "titanDoubt" : "legacyHello"} decorative className="h-24 w-auto" />
                <p className="text-[13px] font-semibold">
                  {query
                    ? "Nada com essa busca"
                    : filtered
                      ? "Nenhuma conversa com esse filtro"
                      : tab === "mine"
                        ? "Nenhuma conversa sua agora"
                        : tab === "team"
                          ? "Ninguém da equipe com conversa agora"
                          : "Fila vazia"}
                </p>
                <p className="text-[12px] text-crm-dim">
                  {query
                    ? "Tente outro nome, empresa ou telefone."
                    : filtered
                      ? "Troque o filtro em Mostrar para ver as outras."
                    : tab === "mine"
                      ? "Veja a Fila: quem escreveu e ainda não tem ninguém atendendo."
                      : tab === "team"
                        ? "Aqui aparecem as conversas que os outros estão atendendo."
                        : "Todo mundo que escreveu já tem alguém atendendo."}
                </p>
              </div>
            ) : (
              <>
                <ul className="divide-y divide-crm-line">
                  {rows.map((c) => (
                    <li key={c.id}>
                      <ConversationRow c={c} selected={c.id === selectedId} now={now} currentUserId={currentUserId} onOpen={() => onOpen(c.id, tab === "team")} />
                    </li>
                  ))}
                </ul>
                {result.hasMore && (
                  <div className="p-3 text-center">
                    {limit < MAX_ROWS ? (
                      <button type="button" onClick={() => setLimit((n) => Math.min(MAX_ROWS, n + PAGE))} className="text-[12.5px] font-semibold text-crm-accent hover:opacity-80">
                        Carregar mais conversas
                      </button>
                    ) : (
                      <p className="text-[11.5px] text-crm-faint">Mostrando as {MAX_ROWS} mais recentes. Use a busca para achar as antigas.</p>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        {panel && <div className="hidden lg:flex min-h-0 flex-col">{panel}</div>}
      </div>
    </section>
  );
}

/** One person in Equipe: how many conversations, how many waiting (and for how long the oldest). */
function TeamChip({
  active,
  onClick,
  label,
  title,
  total,
  waiting,
  since,
  now,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  title?: string;
  total: number;
  waiting: number;
  since?: string | null;
  now?: number;
}) {
  const minutes = since && now ? Math.max(0, Math.round((now - Date.parse(since)) / 60_000)) : null;
  const wait = minutes === null ? "" : minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h`;
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      title={`${title ?? label}: ${total} ${total === 1 ? "conversa" : "conversas"}${waiting > 0 ? `, ${waiting} esperando resposta${wait ? ` (a mais antiga há ${wait})` : ""}` : ""}`}
      className={`rounded-full border px-2.5 py-1 text-[11.5px] leading-none transition-colors ${
        active ? "border-crm-accent bg-crm-accent/10 text-crm-text font-semibold" : "border-crm-line text-crm-dim hover:bg-crm-hover"
      }`}
    >
      {label} · {total}
      {waiting > 0 && (
        <>
          {" "}
          <span className="text-crm-amber font-semibold">· {waiting} esperando</span>
        </>
      )}
    </button>
  );
}
