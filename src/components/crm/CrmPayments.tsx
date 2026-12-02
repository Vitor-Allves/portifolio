"use client";

// Financeiro → Recebimentos (v30): the month's monthly fees per client —
// expected, received, situation — and the payments typed by hand
// ("Registrar pagamento"). A wrong payment is taken out with a reason and
// stays in the client's history.

import { useEffect, useMemo, useState } from "react";
import { CRM_PAYMENT_METHODS, formatBRL, type CrmClientRow, type CrmMonthlyDue, type CrmPaymentsMonth } from "@/lib/crm-types";
import { CRM_ALERT, CRM_BTN_OUTLINE, CRM_BTN_PRIMARY, CRM_FILTER, CRM_INPUT, CRM_LABEL, CRM_LINK_BTN, CRM_TD, CRM_TH } from "./crm-styles";
import { spDate } from "./crm-format";

const brl = (c: number) => formatBRL(c) || "R$ 0";
const day = (d: string) => d.split("-").reverse().join("/");
const monthName = (m: string) => {
  const t = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${m}-01T12:00:00Z`));
  return t.charAt(0).toUpperCase() + t.slice(1);
};
const shiftMonth = (m: string, by: number) => {
  const d = new Date(`${m}-01T12:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + by);
  return d.toISOString().slice(0, 7);
};
const METHOD_LABEL = new Map<string, string>(CRM_PAYMENT_METHODS.map((m) => [m.id, m.label]));

const STATUS: Record<CrmMonthlyDue["status"], { label: string; tone: string }> = {
  pago: { label: "Pago", tone: "bg-crm-green/10 text-crm-green border-crm-green/25" },
  parcial: { label: "Parcial", tone: "bg-crm-amber/10 text-crm-amber border-crm-amber/25" },
  pendente: { label: "Pendente", tone: "bg-crm-red/[0.07] text-crm-red border-crm-red/25" },
  avulso: { label: "Avulso", tone: "bg-crm-sunken text-crm-dim border-crm-line" },
};

type Draft = { clientId: string; amount: string; paidOn: string; refMonth: string; method: string; notes: string };

export default function CrmPayments({ canRegister, version, now }: { canRegister: boolean; version: number; now: number }) {
  const today = spDate(now);
  const [month, setMonth] = useState(today.slice(0, 7));
  const [data, setData] = useState<{ month: string; result: CrmPaymentsMonth | null; error: string | null } | null>(null);
  const [reload, setReload] = useState(0);
  const [clients, setClients] = useState<CrmClientRow[] | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showRemoved, setShowRemoved] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/crm/finance/payments/?month=${month}`)
      .then(async (res) => {
        const body = (await res.json().catch(() => null)) as (CrmPaymentsMonth & { error?: string }) | null;
        if (cancelled) return;
        if (!res.ok || !body) setData({ month, result: null, error: body?.error ?? "Não foi possível carregar os recebimentos." });
        else setData({ month, result: body, error: null });
      })
      .catch(() => !cancelled && setData({ month, result: null, error: "Não foi possível carregar os recebimentos." }));
    return () => {
      cancelled = true;
    };
  }, [month, version, reload]);

  // Every client this person sees, for "Registrar pagamento" (also one without a monthly fee).
  useEffect(() => {
    if (!draft || clients) return;
    let cancelled = false;
    fetch("/api/crm/clients/")
      .then(async (res) => (res.ok ? ((await res.json()) as { clients: CrmClientRow[] }) : null))
      .then((body) => !cancelled && setClients((body?.clients ?? []).filter((c) => c.status !== "encerrado")))
      .catch(() => !cancelled && setClients([]));
    return () => {
      cancelled = true;
    };
  }, [draft, clients]);

  const current = data && data.month === month ? data : null;
  const result = current?.result ?? null;
  const dueByClient = useMemo(() => new Map((result?.dues ?? []).map((d) => [d.clientId, d])), [result]);

  function openForm(clientId = "") {
    const due = clientId ? dueByClient.get(clientId) : undefined;
    const missing = due ? Math.max(0, due.expectedCents - due.receivedCents) : 0;
    setFormError(null);
    setDraft({
      clientId,
      amount: missing > 0 ? (missing / 100).toFixed(2).replace(".", ",") : "",
      paidOn: today,
      refMonth: month,
      method: "pix",
      notes: "",
    });
  }

  async function save() {
    if (!draft) return;
    setBusy(true);
    const res = await fetch("/api/crm/finance/payments/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(draft),
    });
    setBusy(false);
    if (!res.ok) {
      setFormError(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? "Não foi possível registrar.");
      return;
    }
    setDraft(null);
    setReload((n) => n + 1);
  }

  async function remove(id: string) {
    const reason = window.prompt("Por que este pagamento sai da conta? (ele fica no histórico do cliente, marcado)");
    if (!reason || !reason.trim()) return;
    const res = await fetch(`/api/crm/finance/payments/${id}/`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason }),
    });
    if (!res.ok) {
      window.alert(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? "Não foi possível retirar.");
      return;
    }
    setReload((n) => n + 1);
  }

  const payments = (result?.payments ?? []).filter((p) => showRemoved || !p.removedAt);
  const removedCount = (result?.payments ?? []).filter((p) => p.removedAt).length;

  return (
    <section aria-label="Recebimentos" className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className={CRM_LABEL}>Recebimentos</h3>
        <span className="ml-auto flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => setMonth((m) => shiftMonth(m, -1))} className={CRM_FILTER} aria-label="Mês anterior">
            ‹
          </button>
          <input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} aria-label="Mês dos recebimentos" className={CRM_FILTER} />
          <button type="button" onClick={() => setMonth((m) => shiftMonth(m, 1))} className={CRM_FILTER} aria-label="Próximo mês">
            ›
          </button>
          {canRegister && (
            <button type="button" onClick={() => openForm()} className={CRM_BTN_PRIMARY}>
              + Registrar pagamento
            </button>
          )}
        </span>
      </div>

      {draft && (
        <form
          aria-label="Registrar pagamento"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
          className="rounded-2xl border border-crm-line bg-crm-sunken p-4 space-y-3"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
            <label className="block min-w-0 sm:col-span-2 lg:col-span-1">
              <span className={CRM_LABEL}>Cliente</span>
              <select
                value={draft.clientId}
                onChange={(e) => {
                  const due = dueByClient.get(e.target.value);
                  const missing = due ? Math.max(0, due.expectedCents - due.receivedCents) : 0;
                  setDraft({ ...draft, clientId: e.target.value, amount: missing > 0 ? (missing / 100).toFixed(2).replace(".", ",") : draft.amount });
                }}
                aria-label="Cliente do pagamento"
                className={`${CRM_INPUT} mt-1`}
              >
                <option value="">{clients ? "Escolha o cliente" : "Carregando clientes..."}</option>
                {(clients ?? []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.companyName}
                    {c.monthlyCents ? ` · ${brl(c.monthlyCents)}/mês` : ""}
                  </option>
                ))}
              </select>
            </label>
            <label className="block min-w-0">
              <span className={CRM_LABEL}>Valor recebido</span>
              <input value={draft.amount} onChange={(e) => setDraft({ ...draft, amount: e.target.value })} inputMode="decimal" placeholder="R$ 0,00" aria-label="Valor recebido" className={`${CRM_INPUT} mt-1`} />
            </label>
            <label className="block min-w-0">
              <span className={CRM_LABEL}>Data do pagamento</span>
              <input type="date" value={draft.paidOn} max={today} onChange={(e) => setDraft({ ...draft, paidOn: e.target.value })} aria-label="Data do pagamento" className={`${CRM_INPUT} mt-1`} />
            </label>
            <label className="block min-w-0">
              <span className={CRM_LABEL}>Referente ao mês</span>
              <input type="month" value={draft.refMonth} onChange={(e) => setDraft({ ...draft, refMonth: e.target.value })} aria-label="Mês de referência" className={`${CRM_INPUT} mt-1`} />
            </label>
            <label className="block min-w-0">
              <span className={CRM_LABEL}>Forma</span>
              <select value={draft.method} onChange={(e) => setDraft({ ...draft, method: e.target.value })} aria-label="Forma de pagamento" className={`${CRM_INPUT} mt-1`}>
                {CRM_PAYMENT_METHODS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="block min-w-0 sm:col-span-2 lg:col-span-3">
              <span className={CRM_LABEL}>Observação</span>
              <input value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} maxLength={300} placeholder="Opcional" aria-label="Observação do pagamento" className={`${CRM_INPUT} mt-1`} />
            </label>
          </div>
          {formError && (
            <p className={CRM_ALERT} role="alert">
              {formError}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={busy || !draft.clientId} className={CRM_BTN_PRIMARY}>
              {busy ? "Registrando..." : "Registrar pagamento"}
            </button>
            <button type="button" onClick={() => setDraft(null)} className={CRM_BTN_OUTLINE}>
              Cancelar
            </button>
          </div>
        </form>
      )}

      {current?.error && <p className={CRM_ALERT}>{current.error}</p>}
      {!result ? (
        !current?.error && <p className="text-[12.5px] text-crm-faint">Carregando...</p>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3" role="region" aria-label={`Totais de ${monthName(result.month)}`}>
            <div className="rounded-2xl border border-crm-line bg-crm-card px-4 py-3">
              <p className={CRM_LABEL}>Previsto em {monthName(result.month)}</p>
              <p className="mt-1 text-[20px] font-semibold tabular-nums">{brl(result.totals.expectedCents)}</p>
              <p className="text-[11.5px] text-crm-faint">mensalidades dos contratos</p>
            </div>
            <div className="rounded-2xl border border-crm-line bg-crm-card px-4 py-3">
              <p className={CRM_LABEL}>Recebido</p>
              <p className="mt-1 text-[20px] font-semibold tabular-nums text-crm-green">{brl(result.totals.receivedCents)}</p>
              <p className="text-[11.5px] text-crm-faint">pagamentos registrados para o mês</p>
            </div>
            <div className="rounded-2xl border border-crm-line bg-crm-card px-4 py-3">
              <p className={CRM_LABEL}>Falta receber</p>
              <p className={`mt-1 text-[20px] font-semibold tabular-nums ${result.totals.pendingCents > 0 ? "text-crm-amber" : ""}`}>{brl(result.totals.pendingCents)}</p>
              <p className="text-[11.5px] text-crm-faint">{result.dues.filter((d) => d.status === "pendente" || d.status === "parcial").length} cliente(s) em aberto</p>
            </div>
          </div>

          {result.dues.length === 0 ? (
            <p className="text-[12.5px] text-crm-dim">Nenhum cliente com mensalidade neste mês. Cadastre o contrato mensal no cliente (Clientes ativos) ou registre um pagamento avulso.</p>
          ) : (
            <div className="overflow-x-auto rounded-2xl border border-crm-line bg-crm-card">
              <table className="w-full text-[12.5px]" aria-label="Mensalidades do mês">
                <thead>
                  <tr>
                    <th className={CRM_TH}>Cliente</th>
                    <th className={CRM_TH}>Responsável</th>
                    <th className={`${CRM_TH} text-right`}>Mensalidade</th>
                    <th className={`${CRM_TH} text-right`}>Recebido</th>
                    <th className={CRM_TH}>Situação</th>
                    {canRegister && <th className={CRM_TH} aria-label="Ações" />}
                  </tr>
                </thead>
                <tbody>
                  {result.dues.map((d) => (
                    <tr key={d.clientId}>
                      <td className={`${CRM_TD} font-medium`}>{d.clientName}</td>
                      <td className={`${CRM_TD} text-crm-dim`}>{d.ownerName ?? "—"}</td>
                      <td className={`${CRM_TD} text-right tabular-nums`}>{d.expectedCents ? brl(d.expectedCents) : "—"}</td>
                      <td className={`${CRM_TD} text-right tabular-nums`}>{d.receivedCents ? brl(d.receivedCents) : "—"}</td>
                      <td className={CRM_TD}>
                        <span className={`inline-flex px-2 py-0.5 rounded-full border text-[11px] font-medium ${STATUS[d.status].tone}`}>{STATUS[d.status].label}</span>
                      </td>
                      {canRegister && (
                        <td className={`${CRM_TD} text-right whitespace-nowrap`}>
                          {(d.status === "pendente" || d.status === "parcial") && (
                            <button type="button" onClick={() => openForm(d.clientId)} className={CRM_LINK_BTN} aria-label={`Registrar pagamento de ${d.clientName}`}>
                              Registrar pagamento
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="text-[12.5px] font-semibold">Pagamentos de {monthName(result.month)}</h4>
              {removedCount > 0 && (
                <label className="ml-auto flex items-center gap-1.5 text-[12px] text-crm-dim">
                  <input type="checkbox" checked={showRemoved} onChange={(e) => setShowRemoved(e.target.checked)} />
                  Mostrar retirados ({removedCount})
                </label>
              )}
            </div>
            {payments.length === 0 ? (
              <p className="text-[12.5px] text-crm-dim">Nenhum pagamento registrado para este mês.</p>
            ) : (
              <ul className="divide-y divide-crm-line rounded-2xl border border-crm-line bg-crm-card" aria-label="Pagamentos do mês">
                {payments.map((p) => (
                  <li key={p.id} className={`flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-[12.5px] ${p.removedAt ? "opacity-60" : ""}`}>
                    <span className="tabular-nums text-crm-dim w-20">{day(p.paidOn)}</span>
                    <span className="font-medium min-w-0 flex-1">{p.clientName}</span>
                    <span className={`tabular-nums font-semibold ${p.removedAt ? "line-through" : ""}`}>{brl(p.amountCents)}</span>
                    <span className="text-crm-dim">{p.method ? METHOD_LABEL.get(p.method) : "—"}</span>
                    {p.notes && <span className="basis-full text-[11.5px] text-crm-faint">{p.notes}</span>}
                    <span className="basis-full text-[11px] text-crm-faint">
                      Registrado por {p.createdByName ?? "—"}
                      {p.removedAt ? ` · retirado por ${p.removedByName ?? "—"}${p.removeReason ? `: ${p.removeReason}` : ""}` : ""}
                    </span>
                    {canRegister && !p.removedAt && (
                      <button type="button" onClick={() => void remove(p.id)} className={`${CRM_LINK_BTN} !text-[11.5px]`} aria-label={`Retirar pagamento de ${p.clientName}`}>
                        Retirar
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </section>
  );
}

/** The client's panel: its payments, newest first (registering happens in Financeiro). */
export function CrmClientPaymentsList({ clientId, version }: { clientId: string; version?: number }) {
  const [rows, setRows] = useState<{ key: string; list: CrmPaymentsMonth["payments"] | null } | null>(null);
  const key = `${clientId}|${version ?? 0}`;
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/crm/clients/${clientId}/payments/`)
      .then(async (res) => (res.ok ? ((await res.json()) as { payments: CrmPaymentsMonth["payments"] }) : null))
      .then((body) => !cancelled && setRows({ key, list: body?.payments ?? null }))
      .catch(() => !cancelled && setRows({ key, list: null }));
    return () => {
      cancelled = true;
    };
  }, [clientId, key]);
  const list = rows && rows.key === key ? rows.list : undefined;
  const active = (list ?? []).filter((p) => !p.removedAt);
  return (
    <section className="space-y-2" aria-label="Pagamentos do cliente">
      <h3 className={CRM_LABEL}>Pagamentos</h3>
      {list === undefined ? (
        <p className="text-[12px] text-crm-faint">Carregando...</p>
      ) : active.length === 0 ? (
        <p className="text-[12.5px] text-crm-dim">Nenhum pagamento registrado. Registre em Financeiro → Recebimentos.</p>
      ) : (
        <ul className="divide-y divide-crm-line rounded-xl border border-crm-line">
          {active.slice(0, 12).map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-x-3 px-3 py-2 text-[12.5px]">
              <span className="tabular-nums text-crm-dim w-20">{day(p.paidOn)}</span>
              <span className="flex-1 min-w-0 text-crm-dim">ref. {monthName(p.refMonth).toLowerCase()}</span>
              <span className="tabular-nums font-semibold">{brl(p.amountCents)}</span>
              <span className="text-crm-faint">{p.method ? METHOD_LABEL.get(p.method) : ""}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
