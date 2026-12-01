"use client";

// Visão geral with Meta Ads and Google Ads together: what each platform
// contributed, side by side. Each result stays in its own unit — Meta's
// "conversa iniciada" and Google's "conversão" measure different things
// and are never added up (see ad-platforms.ts) — and each cost per result
// divides only that platform's own spend.

import { costPerConversation, costPerGoogleConversion, cpc, ctr, googleRoas, type Totals } from "@/lib/metrics";
import { formatCurrencyBRL, formatDecimalCount, formatInteger, formatPercent } from "@/lib/format";
import { PLATFORM_LABEL, type AdPlatform } from "@/lib/ad-platforms";

type Row = { label: string; value: string };

function PlatformCard({ platform, totals, share }: { platform: AdPlatform; totals: Totals; share: number | null }) {
  const isMeta = platform === "meta";
  const ctrValue = ctr(totals);
  const cpcValue = cpc(totals);
  const result = isMeta ? totals.conversations : (totals.googleConversions ?? null);
  const costPerResult = isMeta ? costPerConversation(totals) : costPerGoogleConversion(totals);
  const rows: Row[] = [
    { label: "Impressões", value: formatInteger(totals.impressions) },
    { label: "Cliques", value: formatInteger(totals.clicks) },
    { label: "CTR", value: ctrValue === null ? "—" : formatPercent(ctrValue) },
    { label: "CPC", value: cpcValue === null ? "—" : formatCurrencyBRL(cpcValue) },
    {
      label: isMeta ? "Conversas iniciadas" : "Conversões",
      value: result === null ? "Não disponível" : isMeta ? formatInteger(result) : formatDecimalCount(result),
    },
    { label: isMeta ? "Custo por conversa" : "Custo por conversão", value: costPerResult === null ? "—" : formatCurrencyBRL(costPerResult) },
  ];
  // Only when the Google accounts register a value for their conversions.
  const roas = isMeta ? null : googleRoas(totals);
  if (roas !== null) {
    rows.push(
      { label: "Valor de conversão", value: formatCurrencyBRL(totals.googleConversionsValue ?? 0) },
      { label: "ROAS", value: `${roas.toFixed(2).replace(".", ",")}x` }
    );
  }
  return (
    <section aria-label={PLATFORM_LABEL[platform]} className="rounded-2xl border border-white/[0.07] bg-intel-surface-1 p-5">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-[13px] font-medium text-intel-text">{PLATFORM_LABEL[platform]}</h3>
        {share !== null && <span className="text-[12px] text-intel-text-dim tabular-nums">{formatPercent(share, 0)} do investimento</span>}
      </div>
      <p className="mt-2 text-[22px] font-semibold text-intel-text tabular-nums">{formatCurrencyBRL(totals.spend)}</p>
      {share !== null && (
        <div className="mt-2 h-1.5 rounded-full bg-white/[0.06] overflow-hidden" aria-hidden="true">
          <div className={`h-full rounded-full ${isMeta ? "bg-intel-cyan" : "bg-amber-300"}`} style={{ width: `${Math.max(0, Math.min(100, share))}%` }} />
        </div>
      )}
      <dl className="mt-4 grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-3">
        {rows.map((r) => (
          <div key={r.label} className="min-w-0">
            <dt className="text-[10px] tracking-[0.08em] uppercase text-intel-text-dim">{r.label}</dt>
            <dd className="mt-0.5 text-[14px] font-semibold text-intel-text tabular-nums truncate">{r.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export default function PlatformSplit({ meta, google }: { meta: Totals; google: Totals }) {
  const total = meta.spend + google.spend;
  const share = (spend: number) => (total > 0 ? (spend / total) * 100 : null);
  return (
    <div>
      <p className="text-[10.5px] tracking-[0.12em] uppercase text-intel-text-dim mb-2.5">Por plataforma</p>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4" role="group" aria-label="Por plataforma">
        <PlatformCard platform="meta" totals={meta} share={share(meta.spend)} />
        <PlatformCard platform="google" totals={google} share={share(google.spend)} />
      </div>
    </div>
  );
}
