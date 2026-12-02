"use client";

// O mês do cliente (asked by Vitor, dez/2026), at the top of the client's
// panel: pick the month, see the media already filled in from the Legado
// Intelligence (Meta and Google, by itself) and type what the client sold
// and billed — the panel then shows what came back to the Legado through a
// success-fee contract and the faturamento ÷ investimento.

import { useEffect, useState, type FormEvent } from "react";
import { formatBRL, monthLabel, monthTitle, type CrmClientDetail, type CrmClientMonthResult } from "@/lib/crm-types";
import { CRM_ALERT, CRM_BTN_PRIMARY, CRM_INPUT, CRM_LABEL } from "./crm-styles";
import { centsToInput } from "./crm-fields";
import { dateTime, todaySp } from "./crm-format";
import { shiftMonth } from "./CrmFollowUpView";
import ClientMediaSection from "./CrmClientMedia";

const reais = (v: number) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(v);
const times = (v: number) => `${v.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}x`;

/** Months to choose: this month back to the client's start (at most 24; 12 when the start isn't known). */
function monthsOf(client: CrmClientDetail, thisMonth: string): string[] {
  const start = client.startedOn ? client.startedOn.slice(0, 7) : shiftMonth(thisMonth, -11);
  const months: string[] = [];
  for (let m = thisMonth; m >= start && months.length < 24; m = shiftMonth(m, -1)) months.push(m);
  return months.length ? months : [thisMonth];
}

export default function ClientMonthBlock({ client, onLinkChanged }: { client: CrmClientDetail; onLinkChanged: () => void }) {
  const thisMonth = todaySp().slice(0, 7);
  const [month, setMonth] = useState(thisMonth);
  const months = monthsOf(client, thisMonth);
  return (
    <section aria-label="Mídia e resultado do mês" className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <label className="block min-w-0">
          <span className={CRM_LABEL}>Mês</span>
          <select value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Mês do cliente" className={`${CRM_INPUT} mt-1`}>
            {months.map((m) => (
              <option key={m} value={m}>
                {monthTitle(m)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <ClientMediaSection clientId={client.id} month={month} onLinkChanged={onLinkChanged} />
      <ClientResultSection key={`${client.id}#${month}`} clientId={client.id} month={month} />
    </section>
  );
}

/** Resultado do cliente no mês: vendas and faturamento (typed by the team), the success fee and the ratios. */
function ClientResultSection({ clientId, month }: { clientId: string; month: string }) {
  const [r, setR] = useState<CrmClientMonthResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<{ salesCount: string; revenue: string; notes: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/crm/clients/${clientId}/results/?month=${month}`)
      .then(async (res) => {
        const body = (await res.json().catch(() => null)) as { result?: CrmClientMonthResult; error?: string } | null;
        if (cancelled) return;
        if (!res.ok || !body?.result) setError(body?.error ?? "Não foi possível carregar o resultado do mês.");
        else setR(body.result);
      })
      .catch(() => !cancelled && setError("Não foi possível falar com o CRM agora."));
    return () => {
      cancelled = true;
    };
  }, [clientId, month]);

  const fields = form ?? {
    salesCount: r?.salesCount != null ? String(r.salesCount) : "",
    revenue: centsToInput(r?.revenueCents ?? null),
    notes: r?.notes ?? "",
  };
  const edit = (patch: Partial<typeof fields>) => {
    setSaved(false);
    setForm({ ...fields, ...patch });
  };

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!form || !r) return;
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/crm/clients/${clientId}/results/`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ month, salesCount: form.salesCount.trim(), revenue: r.valuesHidden ? undefined : form.revenue, notes: form.notes }),
    }).catch(() => null);
    const body = (await res?.json().catch(() => null)) as { result?: CrmClientMonthResult; error?: string } | null;
    setBusy(false);
    if (!res?.ok || !body?.result) return setError(body?.error ?? "Não foi possível falar com o CRM agora.");
    setR(body.result);
    setForm(null);
    setSaved(true);
  }

  if (!r)
    return (
      <section aria-label="Resultado do cliente no mês" className="rounded-xl border border-crm-line bg-crm-sunken/40 p-3">
        {error ? <p className={CRM_ALERT}>{error}</p> : <p className="text-[12px] text-crm-dim">Carregando o resultado do mês...</p>}
      </section>
    );

  const success = r.success;
  return (
    <section aria-label="Resultado do cliente no mês" className="rounded-xl border border-crm-line bg-crm-sunken/40 p-3 space-y-3">
      <div className="flex flex-wrap items-baseline gap-2">
        <h3 className={`${CRM_LABEL} mr-auto`}>Resultado do cliente · {monthLabel(month)}</h3>
        {r.updatedAt && (
          <span className="text-[11px] text-crm-faint">
            Atualizado por {r.updatedByName ?? "—"} em {dateTime(r.updatedAt)}
          </span>
        )}
      </div>

      <form onSubmit={save} className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <label className="block min-w-0">
          <span className="block text-[11.5px] text-crm-dim mb-0.5">Vendas no mês</span>
          <input
            inputMode="numeric"
            value={fields.salesCount}
            disabled={!r.canEdit}
            onChange={(e) => edit({ salesCount: e.target.value.replace(/\D/g, "") })}
            aria-label="Vendas no mês"
            placeholder="Ex.: 12"
            className={CRM_INPUT}
          />
        </label>
        {!r.valuesHidden && (
          <label className="block min-w-0">
            <span className="block text-[11.5px] text-crm-dim mb-0.5">Faturamento do cliente</span>
            <input
              inputMode="decimal"
              value={fields.revenue}
              disabled={!r.canEdit}
              onChange={(e) => edit({ revenue: e.target.value })}
              aria-label="Faturamento do cliente no mês"
              placeholder="R$ 0,00"
              className={CRM_INPUT}
            />
          </label>
        )}
        <label className={`block min-w-0 ${r.valuesHidden ? "sm:col-span-2" : ""}`}>
          <span className="block text-[11.5px] text-crm-dim mb-0.5">Observação</span>
          <input
            value={fields.notes}
            disabled={!r.canEdit}
            onChange={(e) => edit({ notes: e.target.value })}
            maxLength={500}
            aria-label="Observação do resultado"
            placeholder="De onde veio, o que mudou..."
            className={CRM_INPUT}
          />
        </label>
        {r.canEdit && (
          <div className="sm:col-span-3 flex items-center gap-3">
            <button type="submit" disabled={!form || busy} className={CRM_BTN_PRIMARY}>
              {busy ? "Salvando..." : "Salvar resultado"}
            </button>
            {form && (
              <button type="button" onClick={() => setForm(null)} className="text-[12.5px] text-crm-dim hover:text-crm-text">
                Desfazer
              </button>
            )}
            {saved && (
              <span className="text-[12px] text-crm-green" role="status">
                Salvo
              </span>
            )}
          </div>
        )}
      </form>
      {error && (
        <p className={CRM_ALERT} role="alert">
          {error}
        </p>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5" role="list" aria-label={`Retorno de ${monthLabel(month)}`}>
        <div role="listitem" className="rounded-lg border border-crm-line bg-crm-card px-2.5 py-2 min-w-0">
          <span className="block text-[11px] text-crm-dim">Retorno para a Legado (êxito)</span>
          {success ? (
            <>
              <span className="block text-[15px] font-semibold tabular-nums">{success.feeCents !== null ? formatBRL(success.feeCents) : "—"}</span>
              <span className="block text-[11px] text-crm-faint">
                {success.closings === 0
                  ? "Nenhum fechamento registrado no mês"
                  : `${success.closings} ${success.closings === 1 ? "fechamento" : "fechamentos"}${success.dealsCents !== null ? ` · ${formatBRL(success.dealsCents)} vendidos` : ""}`}
              </span>
            </>
          ) : (
            <span className="block text-[12px] text-crm-dim mt-0.5">Sem contrato por êxito</span>
          )}
        </div>
        {!r.valuesHidden && (
          <>
            <div role="listitem" className="rounded-lg border border-crm-line bg-crm-card px-2.5 py-2 min-w-0">
              <span className="block text-[11px] text-crm-dim">Faturamento ÷ investimento</span>
              <span className="block text-[15px] font-semibold tabular-nums">{r.roas !== null ? times(r.roas) : "—"}</span>
              <span className="block text-[11px] text-crm-faint">
                {r.roas !== null
                  ? `${formatBRL(r.revenueCents!)} ÷ ${reais(r.spend!)}`
                  : r.spend === null
                    ? "Sem investimento lido no mês"
                    : "Preencha o faturamento"}
              </span>
            </div>
            <div role="listitem" className="rounded-lg border border-crm-line bg-crm-card px-2.5 py-2 min-w-0">
              <span className="block text-[11px] text-crm-dim">Custo por venda</span>
              <span className="block text-[15px] font-semibold tabular-nums">{r.costPerSale !== null ? reais(r.costPerSale) : "—"}</span>
              <span className="block text-[11px] text-crm-faint">{r.costPerSale !== null ? "investimento ÷ vendas" : r.spend === null ? "Sem investimento lido no mês" : "Preencha as vendas"}</span>
            </div>
          </>
        )}
      </div>
      {success && success.closings === 0 && <p className="text-[11.5px] text-crm-faint">Os fechamentos do êxito são registrados no contrato, em Contratos e serviços.</p>}
    </section>
  );
}
