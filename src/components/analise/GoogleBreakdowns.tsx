"use client";

// Visão geral, Google Ads part: what the conversions were (by conversion
// action), and where/when the Google investment went — device, region (where
// people physically were), day of week and hour. Meta's equivalents stay in
// their own blocks: the platforms report these in different shapes.

import type { GoogleBreakdowns as Breakdowns, GoogleSegmentMetrics } from "@/lib/google-ads-types";
import { GOOGLE_CONVERSION_CATEGORY_LABEL, GOOGLE_DAY_LABEL, GOOGLE_DAY_ORDER, GOOGLE_DEVICE_LABEL } from "@/lib/google-ads-types";
import { formatCurrencyBRL, formatDecimalCount, formatInteger, formatPercent } from "@/lib/format";

const card = "rounded-2xl border border-white/[0.07] bg-intel-surface-1 p-5";
const th = "text-left text-[10.5px] tracking-[0.08em] uppercase text-intel-text-dim font-medium py-2 pr-3 whitespace-nowrap";
const thNum = `${th} text-right`;
const td = "py-2 pr-3 text-[12.5px] text-intel-text border-t border-white/[0.05]";
const tdNum = `${td} text-right tabular-nums text-intel-text-dim whitespace-nowrap`;

type Agg = GoogleSegmentMetrics & { key: string; label: string };

function aggregate<T extends GoogleSegmentMetrics>(rows: T[], keyOf: (r: T) => string, labelOf: (key: string) => string): Agg[] {
  const map = new Map<string, Agg>();
  for (const r of rows) {
    const key = keyOf(r);
    const a = map.get(key) ?? { key, label: labelOf(key), spend: 0, impressions: 0, clicks: 0, conversions: 0, conversionsValue: 0 };
    a.spend += r.spend;
    a.impressions += r.impressions;
    a.clicks += r.clicks;
    a.conversions += r.conversions;
    a.conversionsValue += r.conversionsValue;
    map.set(key, a);
  }
  return [...map.values()];
}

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
  const actions = (() => {
    const map = new Map<string, { name: string; category: string | null; conversions: number; value: number }>();
    for (const r of breakdowns.conversionActions) {
      const a = map.get(r.actionName) ?? { name: r.actionName, category: r.category, conversions: 0, value: 0 };
      a.conversions += r.conversions;
      a.value += r.conversionsValue;
      map.set(r.actionName, a);
    }
    return [...map.values()].sort((a, b) => b.conversions - a.conversions);
  })();
  const totalConversions = actions.reduce((s, a) => s + a.conversions, 0);
  const hasValue = actions.some((a) => a.value > 0);

  const devices = aggregate(breakdowns.devices, (r) => r.device, (k) => GOOGLE_DEVICE_LABEL[k] ?? k).sort((a, b) => b.spend - a.spend);
  const regions = aggregate(breakdowns.regions, (r) => r.region, (k) => k)
    .sort((a, b) => b.spend - a.spend)
    .slice(0, 10);
  const days = aggregate(breakdowns.hours, (r) => r.dayOfWeek, (k) => GOOGLE_DAY_LABEL[k] ?? k).sort(
    (a, b) => GOOGLE_DAY_ORDER.indexOf(a.key) - GOOGLE_DAY_ORDER.indexOf(b.key)
  );
  const hours = aggregate(breakdowns.hours, (r) => String(r.hour), (k) => `${k.padStart(2, "0")}h`)
    .filter((h) => h.conversions > 0 || h.clicks > 0)
    .sort((a, b) => b.conversions - a.conversions || b.clicks - a.clicks)
    .slice(0, 6);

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
