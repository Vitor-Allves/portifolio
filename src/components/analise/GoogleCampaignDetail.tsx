"use client";

// One Google Ads campaign, opened in Campanhas: grupos de anúncios,
// palavras-chave, termos de pesquisa (what people actually typed) and
// anúncios. Read on demand from /api/google-ads/campaign/ — never with the
// dashboard — and kept for the rest of the visit, so reopening the same
// campaign/period doesn't ask Google again.

import { useEffect, useState } from "react";
import type { DateRange } from "@/lib/meta-ads-types";
import {
  GOOGLE_MATCH_TYPE_LABEL,
  GOOGLE_SEARCH_TERM_STATUS_LABEL,
  type GoogleCampaignDetail as Detail,
  type GoogleSegmentMetrics,
} from "@/lib/google-ads-types";
import { statusLabel } from "@/lib/campaign-labels";
import { formatCurrencyBRL, formatDecimalCount, formatInteger, formatPercent } from "@/lib/format";

type Tab = "keywords" | "searchTerms" | "adGroups" | "ads";
const TAB_LABEL: Record<Tab, string> = { keywords: "Palavras-chave", searchTerms: "Termos de pesquisa", adGroups: "Grupos de anúncios", ads: "Anúncios" };
const TABS: Tab[] = ["keywords", "searchTerms", "adGroups", "ads"];
const MAX_ROWS = 50;

const loaded = new Map<string, Detail>();

const th = "text-left text-[10.5px] tracking-[0.08em] uppercase text-intel-text-dim font-medium px-3 py-2 whitespace-nowrap";
const thNum = `${th} text-right`;
const td = "px-3 py-2 text-[12.5px] text-intel-text border-t border-white/[0.05] align-top";
const tdNum = `${td} text-right tabular-nums text-intel-text-dim whitespace-nowrap`;

function MetricCells({ row }: { row: GoogleSegmentMetrics }) {
  const ctrValue = row.impressions > 0 ? (row.clicks / row.impressions) * 100 : null;
  const cpcValue = row.clicks > 0 ? row.spend / row.clicks : null;
  return (
    <>
      <td className={tdNum}>{formatCurrencyBRL(row.spend)}</td>
      <td className={tdNum}>{formatInteger(row.clicks)}</td>
      <td className={tdNum}>{ctrValue === null ? "—" : formatPercent(ctrValue)}</td>
      <td className={tdNum}>{cpcValue === null ? "—" : formatCurrencyBRL(cpcValue)}</td>
      <td className={tdNum}>{formatDecimalCount(row.conversions)}</td>
      <td className={tdNum}>{row.conversions > 0 ? formatCurrencyBRL(row.spend / row.conversions) : "—"}</td>
    </>
  );
}

const METRIC_HEADERS = ["Investimento", "Cliques", "CTR", "CPC", "Conversões", "Custo/conv."];

export default function GoogleCampaignDetail({ accountId, campaignId, range }: { accountId: string; campaignId: string; range: DateRange }) {
  const key = `${accountId}|${campaignId}|${range.since}|${range.until}`;
  const [state, setState] = useState<{ key: string; detail: Detail | null; error: string | null } | null>(null);
  const [tab, setTab] = useState<Tab | null>(null);
  const cached = loaded.get(key);
  const current = cached ? { key, detail: cached, error: null } : state && state.key === key ? state : null;

  useEffect(() => {
    if (loaded.has(key)) return;
    let cancelled = false;
    const qs = new URLSearchParams({ account: accountId, campaign: campaignId, since: range.since, until: range.until });
    fetch(`/api/google-ads/campaign/?${qs}`)
      .then(async (res) => {
        const body = (await res.json().catch(() => null)) as { detail?: Detail; error?: string } | null;
        if (!res.ok || !body?.detail) throw new Error(body?.error ?? "Não foi possível carregar o detalhe da campanha agora.");
        loaded.set(key, body.detail);
        if (!cancelled) setState({ key, detail: body.detail, error: null });
      })
      .catch((err: unknown) => {
        if (!cancelled) setState({ key, detail: null, error: err instanceof Error ? err.message : "Não foi possível carregar o detalhe da campanha agora." });
      });
    return () => {
      cancelled = true;
    };
  }, [key, accountId, campaignId, range.since, range.until]);

  if (!current) {
    return (
      <p className="text-[12px] text-intel-text-dim" role="status">
        Buscando grupos, palavras-chave, termos de pesquisa e anúncios no Google Ads…
      </p>
    );
  }
  if (current.error || !current.detail) {
    return (
      <p className="text-[12px] text-intel-red" role="alert">
        {current.error}
      </p>
    );
  }
  const detail = current.detail;
  const counts: Record<Tab, number> = {
    keywords: detail.keywords.length,
    searchTerms: detail.searchTerms.length,
    adGroups: detail.adGroups.length,
    ads: detail.ads.length,
  };
  const active: Tab = tab ?? TABS.find((t) => counts[t] > 0) ?? "keywords";
  const unavailable = detail.unavailable.includes(active);

  return (
    <section aria-label="Detalhe da campanha no Google Ads" className="space-y-3">
      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Detalhe da campanha">
        {TABS.map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={active === t}
            onClick={() => setTab(t)}
            className={`text-[12px] px-3 py-1.5 rounded-full border transition-colors duration-200 ${
              active === t ? "bg-intel-cyan/[0.12] border-intel-cyan/40 text-intel-text" : "border-white/[0.08] text-intel-text-dim hover:text-intel-text"
            }`}
          >
            {TAB_LABEL[t]} <span className="tabular-nums text-intel-text-dim/70">({counts[t]})</span>
          </button>
        ))}
      </div>

      {unavailable ? (
        <p className="text-[12px] text-amber-300">O Google não respondeu esta parte agora — tente de novo em instantes.</p>
      ) : counts[active] === 0 ? (
        <p className="text-[12px] text-intel-text-dim">
          {active === "searchTerms"
            ? "Nenhum termo de pesquisa neste período (campanhas que não são de Pesquisa não têm essa lista)."
            : `Nenhum item em ${TAB_LABEL[active].toLowerCase()} com veiculação neste período.`}
        </p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-white/[0.06]" role="tabpanel" aria-label={TAB_LABEL[active]}>
          <table className="w-full text-[12.5px]">
            <thead>
              <tr>
                {active === "keywords" && (
                  <>
                    <th className={th}>Palavra-chave</th>
                    <th className={th}>Correspondência</th>
                    <th className={th}>Grupo</th>
                    <th className={thNum}>Índice de qualidade</th>
                  </>
                )}
                {active === "searchTerms" && (
                  <>
                    <th className={th}>Termo pesquisado</th>
                    <th className={th}>Situação</th>
                    <th className={th}>Grupo</th>
                  </>
                )}
                {active === "adGroups" && (
                  <>
                    <th className={th}>Grupo de anúncios</th>
                    <th className={th}>Status</th>
                  </>
                )}
                {active === "ads" && (
                  <>
                    <th className={th}>Anúncio</th>
                    <th className={th}>Grupo</th>
                  </>
                )}
                {METRIC_HEADERS.map((h) => (
                  <th key={h} className={thNum}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {active === "keywords" &&
                detail.keywords.slice(0, MAX_ROWS).map((k, i) => (
                  <tr key={`${k.text}-${k.matchType}-${k.adGroupName}-${i}`}>
                    <td className={`${td} min-w-[170px]`}>{k.text}</td>
                    <td className={`${td} text-intel-text-dim whitespace-nowrap`}>{k.matchType ? (GOOGLE_MATCH_TYPE_LABEL[k.matchType] ?? k.matchType) : "—"}</td>
                    <td className={`${td} text-intel-text-dim whitespace-nowrap`}>{k.adGroupName}</td>
                    <td className={tdNum}>{k.qualityScore === null ? "—" : `${k.qualityScore}/10`}</td>
                    <MetricCells row={k} />
                  </tr>
                ))}
              {active === "searchTerms" &&
                detail.searchTerms.slice(0, MAX_ROWS).map((t, i) => (
                  <tr key={`${t.term}-${t.adGroupName}-${i}`}>
                    <td className={`${td} min-w-[170px]`}>{t.term}</td>
                    <td className={`${td} text-intel-text-dim whitespace-nowrap`}>{t.status ? (GOOGLE_SEARCH_TERM_STATUS_LABEL[t.status] ?? t.status) : "—"}</td>
                    <td className={`${td} text-intel-text-dim whitespace-nowrap`}>{t.adGroupName}</td>
                    <MetricCells row={t} />
                  </tr>
                ))}
              {active === "adGroups" &&
                detail.adGroups.slice(0, MAX_ROWS).map((g) => (
                  <tr key={g.adGroupId}>
                    <td className={`${td} min-w-[170px]`}>{g.name}</td>
                    <td className={`${td} text-intel-text-dim whitespace-nowrap`}>{statusLabel(g.status)}</td>
                    <MetricCells row={g} />
                  </tr>
                ))}
              {active === "ads" &&
                detail.ads.slice(0, MAX_ROWS).map((a) => (
                  <tr key={a.adId}>
                    <td className={`${td} max-w-[360px]`}>
                      <p className="text-intel-text">{a.headlines.slice(0, 3).join(" | ") || "Anúncio sem título"}</p>
                      {a.descriptions[0] && <p className="mt-0.5 text-[11.5px] text-intel-text-dim">{a.descriptions[0]}</p>}
                      {a.finalUrl && <p className="mt-0.5 text-[11px] text-intel-text-dim/70 truncate">{a.finalUrl}</p>}
                    </td>
                    <td className={`${td} text-intel-text-dim whitespace-nowrap`}>
                      {a.adGroupName}
                      <span className="block text-[11px] text-intel-text-dim/70">{statusLabel(a.status)}</span>
                    </td>
                    <MetricCells row={a} />
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      )}
      {counts[active] > MAX_ROWS && (
        <p className="text-[11px] text-intel-text-dim/70">
          Mostrando os {MAX_ROWS} de maior investimento, de {counts[active]}. A lista completa de palavras-chave e termos sai na planilha
          &quot;Palavras-chave e termos de pesquisa (Google)&quot; em Relatórios.
        </p>
      )}
    </section>
  );
}
