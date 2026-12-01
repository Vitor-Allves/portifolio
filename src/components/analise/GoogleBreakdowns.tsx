"use client";

// Visão geral, Google Ads part: what the conversions were (by conversion
// action), and where/when the Google investment went — device, region (where
// people physically were), day of week and hour. Meta's equivalents stay in
// their own blocks: the platforms report these in different shapes.

import type { GoogleBreakdowns as Breakdowns } from "@/lib/google-ads-types";
import { GOOGLE_CONVERSION_CATEGORY_LABEL } from "@/lib/google-ads-types";
import {
  aggregateConversionActions,
  summarizeBestHours,
  summarizeDays,
  summarizeDevices,
  summarizeRegions,
  type GoogleSegmentSummary as Agg,
} from "@/lib/google-breakdowns";
import { formatCurrencyBRL, formatDecimalCount, formatInteger, formatPercent } from "@/lib/format";

const card = "rounded-2xl border border-white/[0.07] bg-intel-surface-1 p-5";
const th = "text-left text-[10.5px] tracking-[0.08em] uppercase text-intel-text-dim font-medium py-2 pr-3 whitespace-nowrap";
const thNum = `${th} text-right`;
const td = "py-2 pr-3 text-[12.5px] text-intel-text border-t border-white/[0.05]";
const tdNum = `${td} text-right tabular-nums text-intel-text-dim whitespace-nowrap`;

function SegmentTable({ title, caption, column, rows }: { title: string; caption: string; column: string; rows: Agg[] }) {
  return (
    <section aria-label={title} className={card}>
      <h3 className="text-[13px] font-medium text-intel-text">{title}</h3>
      <p className="text-[11.5px] text-intel-text-dim mb-3">{caption}</p>
      {rows.length === 0 ? (
        <p className="text-[12px] text-intel-text-dim">Sem dados do Google Ads para este período/filtro.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr>
                <th className={th}>{column}</th>
                <th className={thNum}>Investimento</th>
                <th className={thNum}>Cliques</th>
                <th className={thNum}>CTR</th>
                <th className={thNum}>Conversões</th>
                <th className={thNum}>Custo/conv.</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key}>
                  <td className={td}>{r.label}</td>
                  <td className={tdNum}>{formatCurrencyBRL(r.spend)}</td>
                  <td className={tdNum}>{formatInteger(r.clicks)}</td>
                  <td className={tdNum}>{r.impressions > 0 ? formatPercent((r.clicks / r.impressions) * 100) : "—"}</td>
                  <td className={tdNum}>{formatDecimalCount(r.conversions)}</td>
                  <td className={tdNum}>{r.conversions > 0 ? formatCurrencyBRL(r.spend / r.conversions) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export default function GoogleBreakdowns({ breakdowns }: { breakdowns: Breakdowns }) {
  const actions = aggregateConversionActions(breakdowns.conversionActions);
  const totalConversions = actions.reduce((s, a) => s + a.conversions, 0);
  const hasValue = actions.some((a) => a.value > 0);
  const devices = summarizeDevices(breakdowns);
  const regions = summarizeRegions(breakdowns);
  const days = summarizeDays(breakdowns);
  const hours = summarizeBestHours(breakdowns);

  return (
    <div className="space-y-4">
      <p className="text-[10.5px] tracking-[0.12em] uppercase text-intel-text-dim">Google Ads em detalhe</p>
      <section aria-label="Conversões por tipo de ação (Google)" className={card}>
        <h3 className="text-[13px] font-medium text-intel-text">Conversões por tipo de ação (Google)</h3>
        <p className="text-[11.5px] text-intel-text-dim mb-3">O que foram as conversões do Google Ads: as ações configuradas em cada conta.</p>
        {actions.length === 0 ? (
          <p className="text-[12px] text-intel-text-dim">Nenhuma conversão do Google Ads neste período/filtro.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr>
                  <th className={th}>Ação</th>
                  <th className={th}>Tipo</th>
                  <th className={thNum}>Conversões</th>
                  <th className={thNum}>% do total</th>
                  {hasValue && <th className={thNum}>Valor</th>}
                </tr>
              </thead>
              <tbody>
                {actions.map((a) => (
                  <tr key={a.name}>
                    <td className={td}>{a.name}</td>
                    <td className={`${td} text-intel-text-dim`}>{a.category ? (GOOGLE_CONVERSION_CATEGORY_LABEL[a.category] ?? a.category) : "—"}</td>
                    <td className={tdNum}>{formatDecimalCount(a.conversions)}</td>
                    <td className={tdNum}>{totalConversions > 0 ? formatPercent((a.conversions / totalConversions) * 100, 0) : "—"}</td>
                    {hasValue && <td className={tdNum}>{a.value > 0 ? formatCurrencyBRL(a.value) : "—"}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <SegmentTable title="Dispositivos (Google)" caption="Onde os anúncios do Google Ads apareceram." column="Dispositivo" rows={devices} />
        <SegmentTable title="Regiões (Google)" caption="Estados onde as pessoas estavam — os 10 de maior investimento." column="Região" rows={regions} />
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <SegmentTable title="Dias da semana (Google)" caption="Investimento e resultado por dia da semana no período." column="Dia" rows={days} />
        <SegmentTable title="Melhores horários (Google)" caption="Os horários com mais conversões (e cliques) no período." column="Horário" rows={hours} />
      </div>
    </div>
  );
}
