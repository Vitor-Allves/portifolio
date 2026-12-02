"use client";

import { useEffect, useState } from "react";
import { monthLabel, type CrmClientMedia, type CrmIntelligenceClient, type CrmMediaTotals } from "@/lib/crm-types";
import { objectiveLabel, statusLabel } from "@/lib/campaign-labels";
import { CRM_ALERT, CRM_BTN_OUTLINE, CRM_BTN_PRIMARY, CRM_INPUT, CRM_LABEL, CRM_LINK_BTN, CRM_TD, CRM_TH } from "./crm-styles";
import { dateTime, shortDate } from "./crm-format";

const int = (v: number) => new Intl.NumberFormat("pt-BR").format(Math.round(v));
const money = (v: number | null) => (v === null ? "—" : new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(v));
const pct = (v: number | null) => (v === null ? "—" : `${v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`);

type Tile = { key: keyof CrmMediaTotals; label: string; show: (t: CrmMediaTotals) => string; money?: boolean };

/** The month's media numbers, in the Intelligence's order and wording. */
const TILES: Tile[] = [
  { key: "spend", label: "Investimento", show: (t) => money(t.spend), money: true },
  { key: "reach", label: "Alcance", show: (t) => int(t.reach) },
  { key: "impressions", label: "Impressões", show: (t) => int(t.impressions) },
  { key: "clicks", label: "Cliques", show: (t) => int(t.clicks) },
  { key: "ctr", label: "CTR", show: (t) => pct(t.ctr) },
  { key: "cpc", label: "CPC", show: (t) => money(t.cpc), money: true },
  { key: "cpm", label: "CPM", show: (t) => money(t.cpm), money: true },
];
/** Readings from before the results by objective (Meta only): conversations. */
const OLD_RESULT_TILES: Tile[] = [
  { key: "conversations", label: "Conversas", show: (t) => (t.conversations === null ? "Não disponível" : int(t.conversations)) },
  { key: "costPerConversation", label: "Custo por conversa", show: (t) => (t.conversations === null ? "Não disponível" : money(t.costPerConversation)), money: true },
];

/**
 * Mídia do mês, from the Legado Intelligence (the official source), already
 * filled in: Meta and Google, the results by objective, the investment and
 * the reach — read by itself when the panel opens (every 15 minutes at most
 * for the current month), with "Atualizar agora" for whoever may edit the
 * client. Also the link to the Intelligence client, the campaigns and every
 * reading of the month.
 */
export default function ClientMediaSection({
  clientId,
  month,
  onLinkChanged,
  heading = "Mídia do mês",
}: {
  clientId: string;
  month: string;
  onLinkChanged: () => void;
  heading?: string;
}) {
  const key = `${clientId}#${month}`;
  const [result, setResult] = useState<{ key: string; media: CrmClientMedia | null; error: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error: boolean } | null>(null);
  const [picking, setPicking] = useState<{ options: CrmIntelligenceClient[]; value: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const [id, m] = key.split("#");
    fetch(`/api/crm/clients/${id}/media/?month=${m}`)
      .then(async (res) => {
        const body = (await res.json().catch(() => null)) as { media?: CrmClientMedia; error?: string } | null;
        if (!cancelled) setResult({ key, media: body?.media ?? null, error: res.ok ? null : body?.error ?? "Não foi possível carregar a mídia do mês." });
      })
      .catch(() => !cancelled && setResult({ key, media: null, error: "Não foi possível falar com o CRM agora." }));
    return () => {
      cancelled = true;
    };
  }, [key]);

  const m = result?.key === key ? result.media : null;

  async function call(method: "POST" | "PUT", body: Record<string, unknown>, done: string): Promise<boolean> {
    setBusy(true);
    setMsg(null);
    const res = await fetch(`/api/crm/clients/${clientId}/media/`, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
    const data = (await res?.json().catch(() => null)) as { media?: CrmClientMedia; error?: string } | null;
    setBusy(false);
    if (!res?.ok || !data?.media) {
      setMsg({ text: data?.error ?? "Não foi possível falar com o CRM agora.", error: true });
      return false;
    }
    // A link change answers with the current month; reload the one on screen.
    if (method === "PUT") {
      const again = await fetch(`/api/crm/clients/${clientId}/media/?month=${month}`).then((r) => r.json()).catch(() => null);
      setResult({ key, media: (again as { media?: CrmClientMedia } | null)?.media ?? data.media, error: null });
    } else setResult({ key, media: data.media, error: null });
    setMsg({ text: done, error: false });
    return true;
  }

  async function startPicking() {
    setMsg(null);
    const res = await fetch("/api/crm/intelligence/clients/").catch(() => null);
    const body = (await res?.json().catch(() => null)) as { clients?: CrmIntelligenceClient[]; error?: string } | null;
    if (!res?.ok || !body?.clients) return setMsg({ text: body?.error ?? "Não foi possível listar os clientes do Intelligence.", error: true });
    setPicking({ options: body.clients, value: m?.link?.clientAccessId ?? "" });
  }

  const latest = m?.latest ?? null;
  const moneyHidden = latest !== null && latest.totals.spend === null;
  const objectives = latest?.totals.objectives ?? null;
  const tiles = objectives ? TILES : [...TILES, ...OLD_RESULT_TILES];
  return (
    <section aria-label="Mídia do mês" className="rounded-xl border border-crm-line bg-crm-sunken/40 p-3 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className={`${CRM_LABEL} mr-auto`}>
          {heading} · Legado Intelligence <span className="normal-case font-normal text-crm-faint">(Meta e Google)</span>
        </h3>
        {m?.canSync && (
          <button type="button" disabled={busy} onClick={() => call("POST", { month }, `Números de ${monthLabel(month)} atualizados.`)} className={CRM_BTN_OUTLINE}>
            {busy && !picking ? "Atualizando..." : "Atualizar agora"}
          </button>
        )}
      </div>

      {result?.error && <p className={CRM_ALERT}>{result.error}</p>}
      {!m && !result?.error && <p className="text-[12px] text-crm-dim">Lendo a Meta e o Google...</p>}

      {m && (
        <>
          {picking ? (
            <div className="flex flex-wrap items-end gap-2">
              <label className="block min-w-0 flex-1">
                <span className="block text-[11.5px] text-crm-dim mb-0.5">Cliente no Intelligence</span>
                <select value={picking.value} onChange={(e) => setPicking({ ...picking, value: e.target.value })} aria-label="Cliente no Intelligence" className={CRM_INPUT}>
                  <option value="">— Sem ligação —</option>
                  {picking.options.map((o) => (
                    <option key={o.id} value={o.id} disabled={o.linkedClientId !== null && o.linkedClientId !== clientId}>
                      {o.label} · {o.accountCount} {o.accountCount === 1 ? "conta" : "contas"}
                      {o.linkedClientId && o.linkedClientId !== clientId ? ` (ligado a ${o.linkedClientName})` : ""}
                    </option>
                  ))}
                </select>
              </label>
              <button type="button" onClick={() => setPicking(null)} className={CRM_BTN_OUTLINE}>
                Cancelar
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  const ok = await call("PUT", { clientAccessId: picking.value || null }, picking.value ? "Cliente ligado ao Intelligence." : "Ligação desfeita.");
                  if (ok) {
                    setPicking(null);
                    onLinkChanged();
                  }
                }}
                className={CRM_BTN_PRIMARY}
              >
                Salvar ligação
              </button>
            </div>
          ) : (
            <p className="text-[12.5px] text-crm-dim">
              {m.link ? (
                <>
                  Cliente no Intelligence: <strong className="text-crm-text">{m.link.label}</strong> · {m.link.accountCount} {m.link.accountCount === 1 ? "conta de anúncio" : "contas de anúncio"}
                </>
              ) : m.revoked ? null : (
                "Ainda não ligado a um cliente do Legado Intelligence."
              )}
              {m.canLink && (
                <button type="button" onClick={startPicking} className={`${CRM_LINK_BTN} ${m.link ? "ml-2" : ""}`}>
                  {m.link ? "Trocar" : "Ligar ao Intelligence"}
                </button>
              )}
              {!m.link && !m.revoked && !m.canLink && <span className="text-crm-faint"> Um Administrador ou Gestor faz a ligação.</span>}
            </p>
          )}

          {m.revoked && (
            <p className="text-[12px] text-crm-amber rounded-lg border border-crm-amber/30 bg-crm-amber/[0.06] px-3 py-2" role="note" aria-label="Desativado no Intelligence">
              <strong>{m.revoked.label}</strong> foi desativado no Legado Intelligence em {shortDate(m.revoked.revokedAt.slice(0, 10))}: os números deixam de ser atualizados. Se o
              contrato acabou, mude a situação do cliente para Encerrado.
            </p>
          )}
          {msg && (
            <p className={msg.error ? CRM_ALERT : "text-[12px] text-crm-green font-medium"} role={msg.error ? "alert" : "status"}>
              {msg.text}
            </p>
          )}
          {m.refreshError && (
            <p className="text-[12px] text-crm-amber" role="note">
              {m.refreshError}
            </p>
          )}
          {m.blocked && <p className="text-[12px] text-crm-amber">{m.blocked}</p>}

          {latest ? (
            <div className="space-y-2">
              {objectives && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5" role="list" aria-label={`Resultados de ${monthLabel(month)}`}>
                  {objectives.length === 0 ? (
                    <p className="text-[12px] text-crm-dim">Nenhum resultado no período.</p>
                  ) : (
                    objectives.map((o) => (
                      <div key={o.group} role="listitem" className="rounded-lg border border-crm-accent/25 bg-crm-accent/[0.04] px-3 py-2 min-w-0">
                        <span className="block text-[11px] text-crm-dim truncate">{o.label}</span>
                        <span className="block text-[15px] font-semibold">{o.phrase}</span>
                        {!moneyHidden && (
                          <span className="block text-[11.5px] text-crm-dim tabular-nums">
                            {o.costPerResult !== null ? `${o.costLabel} ${money(o.costPerResult)}` : "Sem custo por resultado"} · investimento {money(o.spend)}
                          </span>
                        )}
                      </div>
                    ))
                  )}
                </div>
              )}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5" role="list" aria-label={`Números de ${monthLabel(month)}`}>
                {tiles
                  .filter((tile) => !(tile.money && moneyHidden))
                  .map((tile) => (
                    <div key={tile.key} role="listitem" className="rounded-lg border border-crm-line bg-crm-card px-2.5 py-2 min-w-0">
                      <span className="block text-[11px] text-crm-dim truncate">{tile.label}</span>
                      <span className="block text-[15px] font-semibold tabular-nums truncate">{tile.show(latest.totals)}</span>
                    </div>
                  ))}
              </div>
              {moneyHidden && <p className="text-[11.5px] text-crm-faint">Seu perfil não vê o investimento e os custos.</p>}
              <p className="text-[11.5px] text-crm-faint">
                Fonte: {latest.source} · {latest.intelligenceClient} · {shortDate(latest.periodFrom)} a {shortDate(latest.periodTo)} ·{" "}
                {latest.syncedByName === "Automático" || latest.syncedByName === null ? "atualizado automaticamente" : `atualizado por ${latest.syncedByName}`} em{" "}
                {dateTime(latest.syncedAt)}. O Intelligence é a fonte oficial destes números.
              </p>
              {latest.missingAccounts.length > 0 && (
                <p className="text-[12px] text-crm-amber" role="note">
                  {latest.missingAccounts.length === 1 ? "Uma conta não pôde ser lida" : `${latest.missingAccounts.length} contas não puderam ser lidas`} nesta leitura (
                  {latest.missingAccounts.join(", ")}): os números não a incluem.
                </p>
              )}
              {latest.campaigns.length > 0 && (
                <details className="rounded-lg border border-crm-line bg-crm-card">
                  <summary className="cursor-pointer px-3 py-2 text-[12.5px] font-semibold">Campanhas ({latest.campaigns.length})</summary>
                  <div className="overflow-x-auto">
                    <table className="w-full text-[12px]" aria-label="Campanhas do mês">
                      <thead className="border-y border-crm-line">
                        <tr>
                          <th className={CRM_TH}>Campanha</th>
                          <th className={CRM_TH}>Objetivo</th>
                          <th className={CRM_TH}>Status</th>
                          {!moneyHidden && <th className={`${CRM_TH} text-right`}>Investimento</th>}
                          <th className={`${CRM_TH} text-right`}>Impressões</th>
                          <th className={`${CRM_TH} text-right`}>Cliques</th>
                          <th className={`${CRM_TH} text-right`}>Conversas</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-crm-line">
                        {latest.campaigns.map((c) => (
                          <tr key={c.id}>
                            <td className={`${CRM_TD} min-w-[10rem]`}>
                              {c.name}
                              <span className="block text-[11px] text-crm-faint">{c.accountName}</span>
                            </td>
                            <td className={`${CRM_TD} whitespace-nowrap`}>{objectiveLabel(c.objective)}</td>
                            <td className={`${CRM_TD} whitespace-nowrap`}>{statusLabel(c.status)}</td>
                            {!moneyHidden && <td className={`${CRM_TD} text-right tabular-nums whitespace-nowrap`}>{money(c.spend)}</td>}
                            <td className={`${CRM_TD} text-right tabular-nums`}>{int(c.impressions)}</td>
                            <td className={`${CRM_TD} text-right tabular-nums`}>{int(c.clicks)}</td>
                            <td className={`${CRM_TD} text-right tabular-nums`}>{c.conversations === null ? "—" : int(c.conversations)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </details>
              )}
              {m.history.length > 1 && (
                <details className="text-[12px]">
                  <summary className="cursor-pointer text-crm-dim">Leituras de {monthLabel(month)} ({m.history.length})</summary>
                  <ol className="mt-1 space-y-0.5 pl-4 list-disc text-crm-dim" aria-label="Histórico de leituras">
                    {m.history.map((h) => (
                      <li key={h.id}>
                        {dateTime(h.syncedAt)} · {h.syncedByName ?? "Automático"} · até {shortDate(h.periodTo)}
                        {h.partial ? " · parcial" : ""}
                      </li>
                    ))}
                  </ol>
                </details>
              )}
            </div>
          ) : (
            m.link &&
            !m.blocked &&
            !m.refreshError && <p className="text-[12px] text-crm-dim">Sem números de {monthLabel(month)} ainda.</p>
          )}
        </>
      )}
    </section>
  );
}
