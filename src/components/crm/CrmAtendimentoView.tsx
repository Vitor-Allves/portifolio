"use client";

import { useEffect, useState, type ReactNode } from "react";
import type { CrmConversation } from "@/lib/crm-types";
import { CRM_INPUT, CRM_SEGMENT_TRACK, crmSegment } from "./crm-styles";
import { ConversationRow } from "./CrmConversationsView";
import { Mascot } from "./crm-brand";

const PAGE = 60;
const MAX_ROWS = 200;

type Tab = "mine" | "queue";
type Result = { key: string; rows: CrmConversation[]; hasMore: boolean; counts: { mineUnread: number; queue: number } };

/**
 * Atendimento (dez/2026): where the team answers the contacts. On the left,
 * "Meus" (the conversations this person attends or whose lead is theirs) and
 * the "Fila" (someone wrote and nobody has the lead nor attends it: anyone
 * takes it with Assumir); on the right, the whole conversation. The Central
 * only follows conversations; answering happens here.
 */
export default function CrmAtendimentoView({
  version,
  now,
  currentUserId,
  selectedId,
  onOpen,
  panel,
  whatsappConfigured,
}: {
  version: number;
  now: number;
  currentUserId: string;
  selectedId: string | null;
  onOpen: (contactId: string) => void;
  /** The open conversation, beside the list on wide screens. */
  panel: ReactNode;
  whatsappConfigured: boolean;
}) {
  const [tab, setTab] = useState<Tab>("mine");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 250);
    return () => clearTimeout(t);
  }, [search]);

  const key = JSON.stringify([tab, query]);
  useEffect(() => {
    let cancelled = false;
    const qs = new URLSearchParams({ scope: tab, limit: String(limit), counts: "1" });
    if (query) qs.set("q", query);
    fetch(`/api/crm/conversations/?${qs}`)
      .then(async (res) => {
        if (!res.ok) throw new Error("fetch failed");
        const data = (await res.json()) as { rows: CrmConversation[]; next: string | null; counts: Result["counts"] };
        if (!cancelled) {
          setResult({ key, rows: data.rows, hasMore: Boolean(data.next), counts: data.counts });
          setError(false);
        }
      })
      .catch(() => !cancelled && setError(true));
    return () => {
      cancelled = true;
    };
  }, [key, tab, query, limit, version]);

  const rows = result?.rows ?? [];
  const loading = !result || result.key !== key;
  const counts = result?.counts;

  return (
    <section aria-label="Tela de atendimento" className="space-y-3">
      {!whatsappConfigured && (
        <p className="text-[12.5px] text-crm-dim max-w-3xl">O WhatsApp ainda não está conectado ao CRM: as conversas aparecem aqui assim que o número for ligado.</p>
      )}
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(260px,320px)_minmax(0,1fr)] 2xl:grid-cols-[minmax(300px,360px)_minmax(0,1fr)] rounded-2xl border border-crm-line bg-crm-card shadow-[var(--crm-shadow)] overflow-hidden h-[calc(100dvh-8.5rem)] min-h-[560px]">
        <div className="flex flex-col min-h-0 min-w-0 lg:border-r lg:border-crm-line">
          <div className="p-3 space-y-2 border-b border-crm-line">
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
            </div>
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
          <div className={`flex-1 min-h-0 overflow-y-auto transition-opacity ${loading && result ? "opacity-60" : ""}`}>
            {error && !result ? (
              <p className="p-4 text-[12.5px] text-crm-red">Não foi possível carregar as conversas agora.</p>
            ) : !result ? (
              <p className="p-4 text-[12.5px] text-crm-dim">Carregando conversas...</p>
            ) : rows.length === 0 ? (
              <div className="flex flex-col items-center text-center gap-2 px-6 py-10">
                <Mascot name={query ? "titanDoubt" : "legacyHello"} decorative className="h-24 w-auto" />
                <p className="text-[13px] font-semibold">
                  {query ? "Nada com essa busca" : tab === "mine" ? "Nenhuma conversa sua agora" : "Fila vazia"}
                </p>
                <p className="text-[12px] text-crm-dim">
                  {query
                    ? "Tente outro nome, empresa ou telefone."
                    : tab === "mine"
                      ? "Veja a Fila: quem escreveu e ainda não tem ninguém atendendo."
                      : "Todo mundo que escreveu já tem alguém atendendo."}
                </p>
              </div>
            ) : (
              <>
                <ul className="divide-y divide-crm-line">
                  {rows.map((c) => (
                    <li key={c.id}>
                      <ConversationRow c={c} selected={c.id === selectedId} now={now} currentUserId={currentUserId} onOpen={() => onOpen(c.id)} />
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

        <div className="hidden lg:flex min-h-0 flex-col">
          {panel ?? (
            <div className="flex-1 flex flex-col items-center justify-center text-center gap-3 px-8 bg-crm-sunken/40">
              <Mascot name="legacyHello" decorative className="h-32 w-auto" />
              <p className="crm-display text-[17px]">Escolha uma conversa</p>
              <p className="text-[12.5px] text-crm-dim max-w-sm">
                {tab === "queue" ? "Abra uma conversa da fila e clique em Assumir para ela passar a ser sua." : "A conversa abre aqui, com o painel do contato no ícone do canto."}
              </p>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
