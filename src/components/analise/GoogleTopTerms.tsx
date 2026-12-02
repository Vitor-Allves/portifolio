"use client";

// Visão geral: "O que mais trouxe contatos no Google" — the searches people
// typed and the keywords with the most conversions among the Google
// campaigns on screen (google-top-terms.ts). Read from
// /api/google-ads/top-terms/ (the same Google read as the PDF's, reused for
// 15 minutes) and kept for the rest of the visit per accounts/campaigns/period.

import { useEffect, useState } from "react";
import type { DateRange } from "@/lib/meta-ads-types";
import { GOOGLE_MATCH_TYPE_LABEL, GOOGLE_SEARCH_TERM_STATUS_LABEL } from "@/lib/google-ads-types";
import type { GoogleTopTerm, GoogleTopTerms as TopTerms } from "@/lib/google-top-terms";
import { formatCurrencyBRL, formatInteger } from "@/lib/format";
import { primaryResultPhrase } from "@/lib/metrics";

const loaded = new Map<string, TopTerms>();

const card = "rounded-2xl border border-white/[0.07] bg-intel-surface-1 p-5";

function TermList({
  title,
  caption,
  rows,
  byConversions,
  detailLabel,
}: {
  title: string;
  caption: string;
  rows: GoogleTopTerm[];
  byConversions: boolean;
  detailLabel: (detail: string | null) => string | null;
}) {
  const valueOf = (r: GoogleTopTerm) => (byConversions ? r.conversions : r.clicks);
  const max = Math.max(...rows.map(valueOf), 1);
  return (
    <section aria-label={title} className="min-w-0">
      <h4 className="text-[12.5px] font-medium text-intel-text">{title}</h4>
      <p className="text-[11.5px] text-intel-text-dim mb-3">{caption}</p>
      {rows.length === 0 ? (
        <p className="text-[12px] text-intel-text-dim">Nada com cliques neste período/filtro.</p>
      ) : (
        <ol className="space-y-2.5">
          {rows.map((r, i) => {
            const detail = detailLabel(r.detail);
            return (
              <li key={r.text} className="flex items-start gap-3">
                <span className="w-5 shrink-0 pt-0.5 text-[12px] tabular-nums text-intel-text-dim">{i + 1}</span>
                <div className="flex-1 min-w-0">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="min-w-0 truncate text-[13px] text-intel-text" title={r.text}>
                      {r.text}
                    </span>
                    <span className="shrink-0 text-[12.5px] tabular-nums text-intel-text">
                      {byConversions ? primaryResultPhrase("googleConversions", r.conversions) : `${formatInteger(r.clicks)} cliques`}
                    </span>
                  </div>
                  <div className="mt-1 h-1.5 rounded-full bg-white/[0.05]" aria-hidden="true">
                    <div className="h-full rounded-full" style={{ width: `${Math.max((valueOf(r) / max) * 100, 2)}%`, backgroundColor: "var(--color-intel-violet)" }} />
                  </div>
                  <div className="mt-1 flex items-baseline justify-between gap-3 text-[11px] text-intel-text-dim">
                    <span className="min-w-0 truncate">
                      {r.campaignName}
                      {detail ? ` · ${detail}` : ""}
                    </span>
                    <span className="shrink-0 tabular-nums">
                      {r.conversions > 0 ? `${formatCurrencyBRL(r.spend / r.conversions)} cada` : `${formatCurrencyBRL(r.spend)} investidos`}
                    </span>
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

export default function GoogleTopTerms({ accountIds, campaignIds, range }: { accountIds: string[]; campaignIds: string[]; range: DateRange }) {
  const accounts = [...accountIds].sort().join(",");
  const campaigns = [...campaignIds].sort().join(",");
  const key = `${accounts}|${campaigns}|${range.since}|${range.until}`;
  const [state, setState] = useState<{ key: string; topTerms: TopTerms | null; error: string | null } | null>(null);
  const cached = loaded.get(key);
  const current = cached ? { key, topTerms: cached, error: null } : state && state.key === key ? state : null;

  useEffect(() => {
    if (loaded.has(key) || !accounts) return;
    let cancelled = false;
    const qs = new URLSearchParams({ accounts, campaigns, since: range.since, until: range.until });
    fetch(`/api/google-ads/top-terms/?${qs}`)
      .then(async (res) => {
        const body = (await res.json().catch(() => null)) as { topTerms?: TopTerms; error?: string } | null;
        if (!res.ok || !body?.topTerms) throw new Error(body?.error ?? "Não foi possível carregar as pesquisas do Google Ads agora.");
        loaded.set(key, body.topTerms);
        if (!cancelled) setState({ key, topTerms: body.topTerms, error: null });
      })
      .catch((err: unknown) => {
        if (!cancelled) setState({ key, topTerms: null, error: err instanceof Error ? err.message : "Não foi possível carregar as pesquisas do Google Ads agora." });
      });
    return () => {
      cancelled = true;
    };
  }, [key, accounts, campaigns, range.since, range.until]);

  const topTerms = current?.topTerms ?? null;
  // Campaigns that aren't Search (Performance Max, Display...) have no
  // searches or keywords to show: the block steps aside for them.
  if (topTerms && topTerms.searchTerms.length === 0 && topTerms.keywords.length === 0) return null;

  const byConversions = topTerms?.ranksByConversions ?? true;
  return (
    <section aria-label="O que mais trouxe contatos no Google" className={card}>
      <h3 className="text-[13px] font-medium text-intel-text">O que mais trouxe contatos no Google</h3>
      <p className="text-[11.5px] text-intel-text-dim mb-4">
        {byConversions
          ? "As pesquisas e palavras-chave com mais conversões no período (formulário, ligação, WhatsApp... — as ações configuradas na conta)."
          : "Nenhuma pesquisa gerou conversão neste período — abaixo, as mais clicadas."}
      </p>
      {!current ? (
        <p className="text-[12px] text-intel-text-dim" role="status">
          Buscando as pesquisas no Google Ads…
        </p>
      ) : current.error || !topTerms ? (
        <p className="text-[12px] text-intel-red" role="alert">
          {current.error}
        </p>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <TermList
            title="Pesquisas"
            caption="O que as pessoas digitaram no Google."
            rows={topTerms.searchTerms}
            byConversions={byConversions}
            detailLabel={(d) => (d && d !== "NONE" ? (GOOGLE_SEARCH_TERM_STATUS_LABEL[d] ?? null) : null)}
          />
          <TermList
            title="Palavras-chave"
            caption="As palavras-chave da conta que acionaram os anúncios."
            rows={topTerms.keywords}
            byConversions={byConversions}
            detailLabel={(d) => (d ? `correspondência ${(GOOGLE_MATCH_TYPE_LABEL[d] ?? d).toLowerCase()}` : null)}
          />
        </div>
      )}
    </section>
  );
}
