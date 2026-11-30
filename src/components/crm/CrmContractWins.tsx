"use client";

// Contrato por êxito (v29): the deals the client closed, the Legado's fee on
// each one and when it comes in (installments month by month). A closing
// keeps the percentage and installments the contract had when it was
// registered; a wrong one is taken out of the totals with a reason, never
// deleted.

import { useState } from "react";
import { formatBRL, parseMoneyToCents, successSchedule, successTermsText, type CrmClientDetail, type CrmContract } from "@/lib/crm-types";
import { CRM_ALERT, CRM_BTN_PRIMARY, CRM_INPUT, CRM_LABEL, CRM_LINK_BTN } from "./crm-styles";
import { brDay } from "./crm-fields";

const todaySp = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
const monthShort = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  return `${["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"][m - 1]}/${String(y).slice(2)}`;
};

/** "13× de R$ 38,46 (jan/27 a jan/28)" or "R$ 500,00 em dez/26". */
function scheduleText(feeCents: number, installments: number, closedOn: string, firstOffset: number): string {
  const s = successSchedule(feeCents, installments, closedOn, firstOffset);
  if (s.length === 1) return `${formatBRL(s[0].cents)} em ${monthShort(s[0].month)}`;
  return `${s.length}× de ${formatBRL(s[0].cents)} (${monthShort(s[0].month)} a ${monthShort(s[s.length - 1].month)})`;
}

export default function CrmContractWins({
  clientId,
  contract: k,
  canEdit,
  onSaved,
}: {
  clientId: string;
  contract: CrmContract;
  /** Edits the client and sees contract values. */
  canEdit: boolean;
  onSaved: (client: CrmClientDetail) => void;
}) {
  const [closedOn, setClosedOn] = useState(todaySp());
  const [value, setValue] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [reason, setReason] = useState("");

  if (k.billing !== "exito") return null;
  const pct = k.successPct ?? 0;
  const installments = k.successInstallments ?? 1;
  const firstOffset = k.successFirstOffset ?? 0;
  let previewCents: number | null = null;
  try {
    const cents = parseMoneyToCents(value);
    previewCents = cents && cents > 0 ? Math.round((cents * pct) / 100) : null;
  } catch {
    previewCents = null;
  }
  const t = k.successTotals;

  async function call(url: string, method: "POST" | "DELETE", body: unknown): Promise<boolean> {
    setBusy(true);
    setError(null);
    const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
    const data = (await res?.json().catch(() => null)) as { client?: CrmClientDetail; error?: string } | null;
    setBusy(false);
    if (!res?.ok || !data?.client) {
      setError(data?.error ?? "Não foi possível salvar agora.");
      return false;
    }
    onSaved(data.client);
    return true;
  }

  return (
    <section aria-label={`Fechamentos do contrato ${k.number}`} className="mt-2 rounded-lg border border-crm-line bg-crm-sunken/60 p-2.5 space-y-2">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h4 className={CRM_LABEL}>Fechamentos do cliente</h4>
        <span className="text-[11.5px] text-crm-dim">Êxito {successTermsText(k.successPct, k.successInstallments, k.successFirstOffset)}</span>
      </div>
      {t && (
        <dl className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[12px]" aria-label="Totais do êxito">
          {(
            [
              ["Fechado pelo cliente", t.dealsCents],
              ["Êxito da Legado", t.feeCents],
              ["Já venceu (até este mês)", t.receivedCents],
              ["A receber", t.toReceiveCents],
            ] as const
          ).map(([label, cents]) => (
            <div key={label} className="rounded-md bg-crm-card border border-crm-line px-2 py-1.5">
              <dt className="text-[10.5px] text-crm-faint">{label}</dt>
              <dd className="font-semibold tabular-nums">{formatBRL(cents)}</dd>
            </div>
          ))}
        </dl>
      )}

      {canEdit && k.status === "vigente" && (
        <form
          aria-label="Registrar fechamento"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await call(`/api/crm/clients/${clientId}/contracts/${k.id}/wins/`, "POST", { closedOn, value, description })) {
              setValue("");
              setDescription("");
            }
          }}
          className="grid grid-cols-2 gap-2 items-end"
        >
          <label className="block min-w-0">
            <span className={CRM_LABEL}>Data</span>
            <input type="date" required value={closedOn} max={todaySp()} onChange={(e) => setClosedOn(e.target.value)} aria-label="Data do fechamento" className={`${CRM_INPUT} mt-1`} />
          </label>
          <label className="block min-w-0">
            <span className={CRM_LABEL}>Valor fechado (R$)</span>
            <input required value={value} onChange={(e) => setValue(e.target.value)} inputMode="decimal" placeholder="0,00" aria-label="Valor do contrato fechado" className={`${CRM_INPUT} mt-1`} />
          </label>
          <label className="block min-w-0 col-span-2">
            <span className={CRM_LABEL}>Descrição (opcional)</span>
            <input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={300} placeholder="Quem fechou, qual contrato..." aria-label="Descrição do fechamento" className={`${CRM_INPUT} mt-1`} />
          </label>
          <div className="col-span-2 flex flex-wrap items-center gap-x-3 gap-y-1">
            <button type="submit" disabled={busy || !value.trim() || !closedOn} className={CRM_BTN_PRIMARY}>
              {busy ? "Registrando..." : "Registrar fechamento"}
            </button>
            {previewCents !== null && closedOn && (
              <p className="text-[11.5px] text-crm-dim">
                Êxito: <strong className="text-crm-text">{formatBRL(previewCents)}</strong> · {scheduleText(previewCents, installments, closedOn, firstOffset)}
              </p>
            )}
          </div>
        </form>
      )}
      {error && (
        <p className={CRM_ALERT} role="alert">
          {error}
        </p>
      )}

      {k.wins.length === 0 ? (
        <p className="text-[11.5px] text-crm-faint">Nenhum fechamento registrado ainda.</p>
      ) : (
        <ul className="divide-y divide-crm-line" aria-label="Fechamentos registrados">
          {k.wins.map((w) => (
            <li key={w.id} className={`py-1.5 text-[12px] ${w.removedAt ? "opacity-60" : ""}`}>
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-semibold">{brDay(w.closedOn)}</span>
                {w.description && <span className="text-crm-dim">{w.description}</span>}
                {w.dealCents !== null && w.feeCents !== null && (
                  <span className="tabular-nums">
                    {formatBRL(w.dealCents)} → <strong>{formatBRL(w.feeCents)}</strong>
                    <span className="text-crm-faint"> · {scheduleText(w.feeCents, w.installments, w.closedOn, w.firstOffset)}</span>
                  </span>
                )}
                {canEdit && !w.removedAt && removing !== w.id && (
                  <button type="button" onClick={() => (setRemoving(w.id), setReason(""))} className={`${CRM_LINK_BTN} ml-auto !text-[11.5px]`} aria-label={`Retirar o fechamento de ${brDay(w.closedOn)}`}>
                    Retirar
                  </button>
                )}
              </div>
              {w.removedAt && (
                <p className="text-[11px] text-crm-faint">
                  Retirado da conta{w.removedByName ? ` por ${w.removedByName}` : ""}
                  {w.removeReason ? `: ${w.removeReason}` : ""}
                </p>
              )}
              {removing === w.id && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (await call(`/api/crm/clients/${clientId}/contracts/${k.id}/wins/${w.id}/`, "DELETE", { reason })) setRemoving(null);
                  }}
                  className="mt-1 flex flex-wrap items-center gap-2"
                >
                  <input
                    autoFocus
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    maxLength={300}
                    placeholder="Por que sai da conta? (valor errado, negócio desfeito...)"
                    aria-label="Motivo para retirar o fechamento"
                    className={`${CRM_INPUT} !w-auto flex-1 min-w-[12rem] !py-1`}
                  />
                  <button type="submit" disabled={busy || !reason.trim()} className={`${CRM_LINK_BTN} !text-[12px]`}>
                    Confirmar
                  </button>
                  <button type="button" onClick={() => setRemoving(null)} className="text-[12px] text-crm-dim hover:text-crm-text">
                    Cancelar
                  </button>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
