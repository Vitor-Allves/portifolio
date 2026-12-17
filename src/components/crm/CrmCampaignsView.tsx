"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type CrmFacets, type CrmTeamMember, type CrmTemplate } from "@/lib/crm-types";
import {
  AB_PERCENT,
  AB_WAIT_MINUTES,
  CAMPAIGN_HEADER_IMAGES,
  MAX_EXCLUDED,
  PARAM_SOURCES,
  campaignStatusLabel,
  type AbVariantCounts,
  type AudienceMember,
  type AudiencePreview,
  type CampaignAudience,
  type CampaignCounts,
  type CampaignDetail,
  type CampaignHeaderImage,
  type CampaignParam,
  type CampaignStatus,
  type CampaignSummary,
  type ParamSource,
  type SavedAudience,
} from "@/lib/crm-campaign-rules";
import { CRM_ALERT, CRM_BTN_OUTLINE, CRM_BTN_PRIMARY, CRM_INPUT, CRM_LABEL, CRM_LINK_BTN, CRM_TD, CRM_TH } from "./crm-styles";
import { dateTime } from "./crm-format";
import { Mascot } from "./crm-brand";
import { useCatalog } from "./crm-catalog-context";

const STATUS_TONE: Record<CampaignStatus, string> = {
  rascunho: "bg-crm-sunken text-crm-dim border-crm-line",
  enviando: "bg-crm-accent/10 text-crm-accent border-crm-accent/25",
  pausada: "bg-crm-amber/10 text-crm-amber border-crm-amber/25",
  concluida: "bg-crm-green/10 text-crm-green border-crm-green/25",
  cancelada: "bg-crm-red/10 text-crm-red border-crm-red/25",
};

const RECIPIENT_LABEL: Record<string, string> = {
  pendente: "Na fila",
  enviando: "Enviando",
  enviada: "Enviada",
  falhou: "Falhou",
  pulada: "Ficou de fora",
  aguardando: "Aguardando o vencedor",
};
const DELIVERY_LABEL: Record<string, string> = { sent: "Enviada", delivered: "Entregue", read: "Lida", failed: "Falhou" };

function StatusPill({ status }: { status: CampaignStatus }) {
  return <span className={`inline-block rounded-full border px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap ${STATUS_TONE[status]}`}>{campaignStatusLabel(status)}</span>;
}

function ScheduledBadge({ at }: { at: string }) {
  return (
    <span className="inline-block rounded-full border border-crm-accent/40 bg-crm-accent/[0.08] px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap text-crm-accent">
      Agendada · {dateTime(at)}
    </span>
  );
}

/** The next 8 am (today's, if it's still ahead), as a datetime-local value. */
function nextMorning(): string {
  const d = new Date();
  if (d.getHours() >= 8) d.setDate(d.getDate() + 1);
  d.setHours(8, 0, 0, 0);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function ColdBadge() {
  return (
    <span className="inline-block rounded-full border border-crm-amber/40 bg-crm-amber/[0.08] px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap text-crm-amber">
      Prospecção fria
    </span>
  );
}

async function api<T>(url: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(url, {
    method: init?.method ?? "GET",
    headers: init?.body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !data) throw new Error(data?.error ?? "Não foi possível falar com o CRM agora.");
  return data;
}

const pctOf = (n: number, of: number) => (of > 0 ? `${Math.round((n / of) * 100)}%` : "—");

type Screen = { kind: "list" } | { kind: "edit"; id: string | null } | { kind: "detail"; id: string };

export default function CrmCampaignsView({
  team,
  canSend,
  templatesConfigured,
  onOpenContact,
}: {
  team: CrmTeamMember[];
  canSend: boolean;
  templatesConfigured: boolean;
  onOpenContact: (contactId: string) => void;
}) {
  const [screen, setScreen] = useState<Screen>({ kind: "list" });
  if (screen.kind === "edit")
    return (
      <CampaignEditor
        key={screen.id ?? "new"}
        id={screen.id}
        team={team}
        canSend={canSend}
        templatesConfigured={templatesConfigured}
        onBack={() => setScreen({ kind: "list" })}
        onStarted={(id) => setScreen({ kind: "detail", id })}
      />
    );
  if (screen.kind === "detail")
    return <CampaignResults key={screen.id} id={screen.id} canSend={canSend} autoSend onBack={() => setScreen({ kind: "list" })} onOpenContact={onOpenContact} />;
  return <CampaignList canSend={canSend} onNew={() => setScreen({ kind: "edit", id: null })} onOpen={(c) => setScreen(c.status === "rascunho" ? { kind: "edit", id: c.id } : { kind: "detail", id: c.id })} />;
}

// ---------------- list ----------------

function CampaignList({ canSend, onNew, onOpen }: { canSend: boolean; onNew: () => void; onOpen: (c: CampaignSummary) => void }) {
  const [campaigns, setCampaigns] = useState<CampaignSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<{ campaigns: CampaignSummary[] }>("/api/crm/campaigns/")
      .then((d) => !cancelled && setCampaigns(d.campaigns))
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <section aria-label="Campanhas" className="space-y-4 max-w-5xl">
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-[12.5px] text-crm-dim">
          {canSend ? "Monte o público, escolha o modelo e envie." : "Monte a campanha e salve o rascunho. Um Administrador ou Gestor faz o disparo."}
        </p>
        <button type="button" onClick={onNew} className={`${CRM_BTN_PRIMARY} ml-auto gap-1`}>
          <span aria-hidden="true">+</span> Nova campanha
        </button>
      </div>
      {error && (
        <p className={CRM_ALERT} role="alert">
          {error}
        </p>
      )}
      {campaigns && campaigns.length === 0 && (
        <div className="flex items-end gap-4 rounded-2xl border border-crm-line bg-crm-card shadow-[var(--crm-shadow)] px-6 pt-5 max-w-xl overflow-hidden">
          <div className="pb-5">
            <p className="crm-display text-[17px] mb-1">Nenhuma campanha ainda</p>
            <p className="text-[12.5px] text-crm-dim leading-relaxed">
              Uma campanha manda um modelo aprovado do WhatsApp para um grupo de contatos, por exemplo todos os leads do BNI que aceitaram contato.
              Só recebe quem aceitou contato e não pediu para sair.
            </p>
          </div>
          <Mascot name="legacyHello" decorative className="h-28 w-auto shrink-0" />
        </div>
      )}
      {!campaigns && !error && <p className="text-[12.5px] text-crm-dim">Carregando campanhas...</p>}
      {campaigns && campaigns.length > 0 && (
        <ul className="space-y-2">
          {campaigns.map((c) => {
            const k = c.counts;
            return (
              <li key={c.id}>
                <button
                  type="button"
                  onClick={() => onOpen(c)}
                  className="w-full text-left rounded-xl border border-crm-line bg-crm-card px-4 py-3 shadow-[var(--crm-shadow)] hover:border-crm-line-strong transition-colors"
                >
                  <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="font-semibold text-[14px] min-w-0 truncate">{c.name}</span>
                    <StatusPill status={c.status} />
                    {c.status === "rascunho" && c.scheduledFor && <ScheduledBadge at={c.scheduledFor} />}
                    {c.coldOutreach && <ColdBadge />}
                    <span className="text-[11.5px] text-crm-faint ml-auto">
                      {c.startedAt ? `Enviada em ${dateTime(c.startedAt)}${c.startedByName ? ` por ${c.startedByName}` : ""}` : `Criada em ${dateTime(c.createdAt)}${c.createdByName ? ` por ${c.createdByName}` : ""}`}
                    </span>
                  </span>
                  <span className="mt-1 block text-[12px] text-crm-dim">
                    {c.status === "rascunho" ? (
                      <>
                        {c.scheduledFor ? `Começa sozinha em ${dateTime(c.scheduledFor)}${c.scheduledByName ? ` (agendada por ${c.scheduledByName})` : ""}` : "Rascunho"}
                        {c.templateName ? ` · modelo ${c.templateName}` : " · sem modelo escolhido"}
                        {c.ab ? ` × ${c.ab.templateName ?? "modelo B"} (teste A/B${c.ab.winner ? `, venceu o ${c.ab.winner.toUpperCase()}` : ""})` : ""}
                        {c.scheduleError ? ` · o agendamento não saiu: ${c.scheduleError}` : ""}
                      </>
                    ) : (
                      <>
                        {k.sent} enviadas · {k.delivered} entregues · {k.read} lidas · {k.replied} responderam
                        {k.interested > 0 ? ` · ${k.interested} ${k.interested === 1 ? "interessado" : "interessados"}` : ""}
                        {k.failed > 0 ? ` · ${k.failed} falharam` : ""}
                        {k.pending > 0 ? ` · ${k.pending} na fila` : ""}
                        {k.waiting > 0 ? ` · ${k.waiting} aguardando o vencedor` : ""}
                        {c.ab ? (c.ab.winner ? ` · teste A/B: venceu o ${c.ab.winner.toUpperCase()}` : " · teste A/B") : ""}
                      </>
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

// ---------------- editor ----------------

const EMPTY_AUDIENCE: CampaignAudience = {};

/** The filters a saved audience holds (everything but the people taken out by hand). */
type FilterKey = Exclude<keyof CampaignAudience, "exclude">;
const filtersOf = ({ exclude: _out, ...filters }: CampaignAudience): Omit<CampaignAudience, "exclude"> => {
  void _out;
  return filters;
};
const sameFilters = (a: CampaignAudience, b: CampaignAudience) => {
  const norm = (x: CampaignAudience) => JSON.stringify(Object.entries(filtersOf(x)).sort(([k1], [k2]) => k1.localeCompare(k2)));
  return norm(a) === norm(b);
};

function placeholdersOf(body: string | null | undefined): number {
  return new Set(body?.match(/\{\{\d+\}\}/g) ?? []).size;
}

function CampaignEditor({
  id: initialId,
  team,
  canSend,
  templatesConfigured,
  onBack,
  onStarted,
}: {
  id: string | null;
  team: CrmTeamMember[];
  canSend: boolean;
  templatesConfigured: boolean;
  onBack: () => void;
  onStarted: (id: string) => void;
}) {
  const { options, tagGroups, stages } = useCatalog();
  const [id, setId] = useState(initialId);
  const [loaded, setLoaded] = useState(initialId === null);
  const [name, setName] = useState("");
  const [audience, setAudience] = useState<CampaignAudience>(EMPTY_AUDIENCE);
  const [template, setTemplate] = useState<{ name: string; language: string; body: string | null } | null>(null);
  const [params, setParams] = useState<CampaignParam[]>([]);
  const [coldOutreach, setColdOutreach] = useState(false);
  const [headerImage, setHeaderImage] = useState<CampaignHeaderImage | null>(null);
  /** Teste A/B (dez/2026): model B, its fields and image, the share for each model and the wait before the winner goes out. */
  const [abOn, setAbOn] = useState(false);
  const [abTemplate, setAbTemplate] = useState<{ name: string; language: string; body: string | null } | null>(null);
  const [abParams, setAbParams] = useState<CampaignParam[]>([]);
  const [abHeaderImage, setAbHeaderImage] = useState<CampaignHeaderImage | null>(null);
  const [abPercent, setAbPercent] = useState<number>(AB_PERCENT.default);
  const [abWait, setAbWait] = useState<number>(AB_WAIT_MINUTES.default);
  const [templates, setTemplates] = useState<CrmTemplate[] | null>(null);
  const [templatesError, setTemplatesError] = useState<string | null>(null);
  const [facets, setFacets] = useState<CrmFacets>({ segments: [], cities: [] });
  const [preview, setPreview] = useState<{ key: string; data: AudiencePreview } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  /** Agendamento: when it starts on its own (sent by the server, no page open), and who set it. */
  const [scheduled, setScheduled] = useState<{ at: string; by: string | null } | null>(null);
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const [scheduling, setScheduling] = useState(false);
  const [scheduleAt, setScheduleAt] = useState(nextMorning);
  const [saved, setSaved] = useState<SavedAudience[]>([]);
  const [savingAs, setSavingAs] = useState<string | null>(null);
  /** Feedback next to the audience controls (saved audiences, people taken out). */
  const [audienceMsg, setAudienceMsg] = useState<{ error: boolean; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<CrmFacets>("/api/crm/facets/").then((f) => !cancelled && setFacets(f)).catch(() => {});
    api<{ audiences: SavedAudience[] }>("/api/crm/campaigns/audiences/").then((d) => !cancelled && setSaved(d.audiences)).catch(() => {});
    if (templatesConfigured) {
      api<{ templates: CrmTemplate[] }>("/api/crm/templates/")
        .then((d) => !cancelled && setTemplates(d.templates))
        .catch((e: Error) => !cancelled && setTemplatesError(e.message));
    }
    if (initialId) {
      api<{ campaign: CampaignDetail }>(`/api/crm/campaigns/${initialId}/`)
        .then(({ campaign: c }) => {
          if (cancelled) return;
          setName(c.name);
          setAudience(c.audience);
          setTemplate(c.templateName && c.templateLanguage ? { name: c.templateName, language: c.templateLanguage, body: c.templateBody } : null);
          setParams(c.params);
          setColdOutreach(c.coldOutreach);
          setHeaderImage(c.headerImage);
          if (c.ab) {
            setAbOn(true);
            setAbTemplate(c.ab.templateName && c.ab.templateLanguage ? { name: c.ab.templateName, language: c.ab.templateLanguage, body: c.ab.templateBody } : null);
            setAbParams(c.ab.params);
            setAbHeaderImage(c.ab.headerImage);
            setAbPercent(c.ab.percent);
            setAbWait(c.ab.waitMinutes);
          }
          setScheduled(c.scheduledFor ? { at: c.scheduledFor, by: c.scheduledByName } : null);
          setScheduleError(c.scheduleError);
          setLoaded(true);
        })
        .catch((e: Error) => !cancelled && setError(e.message));
    }
    return () => {
      cancelled = true;
    };
  }, [initialId, templatesConfigured]);

  // Live count of who receives it, refreshed a moment after the filters or the message change.
  const [imagesVersion, setImagesVersion] = useState(0);
  const [showImageUploader, setShowImageUploader] = useState(false);
  const paramCount = placeholdersOf(template?.body);
  /** What Meta says about the chosen template now (image on top, unsubscribe button); null until the list loads. */
  const meta = (template && templates?.find((t) => t.name === template.name && t.language === template.language)) || null;
  const needsImage = meta?.header === "image";
  const abParamCount = placeholdersOf(abTemplate?.body);
  const abMeta = (abOn && abTemplate && templates?.find((t) => t.name === abTemplate.name && t.language === abTemplate.language)) || null;
  const abNeedsImage = abMeta?.header === "image";
  // Teste A/B: who has no uploaded image is left out only when both models need one.
  const audienceImage: CampaignHeaderImage | null = !needsImage
    ? null
    : abOn && headerImage === "contato" && !(abNeedsImage && abHeaderImage === "contato")
      ? null
      : headerImage;
  const previewKey = JSON.stringify({ audience, params, body: template?.body ?? null, coldOutreach, audienceImage, imagesVersion });
  useEffect(() => {
    if (!loaded) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      api<{ preview: AudiencePreview }>("/api/crm/campaigns/preview/", {
        method: "POST",
        body: { audience, params, templateBody: template?.body ?? null, coldOutreach, headerImage: audienceImage },
      })
        .then((d) => !cancelled && setPreview({ key: previewKey, data: d.preview }))
        .catch((e: Error) => !cancelled && setError(e.message));
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [previewKey, loaded, audience, params, template, coldOutreach, audienceImage]);
  const pv = preview?.data ?? null;
  const previewStale = preview?.key !== previewKey;

  function pickTemplate(value: string) {
    const t = templates?.find((x) => `${x.name}|${x.language}` === value) ?? null;
    setTemplate(t ? { name: t.name, language: t.language, body: t.bodyText } : null);
    setHeaderImage(t?.header === "image" ? CAMPAIGN_HEADER_IMAGES[0].id : null);
    const n = placeholdersOf(t?.bodyText);
    setParams((prev) => Array.from({ length: n }, (_, i) => prev[i] ?? { source: i === 0 ? "first_name" : "text", text: "" }));
  }

  function setParam(i: number, patch: Partial<CampaignParam>) {
    setParams((prev) => prev.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  }

  function pickAbTemplate(value: string) {
    const t = templates?.find((x) => `${x.name}|${x.language}` === value) ?? null;
    setAbTemplate(t ? { name: t.name, language: t.language, body: t.bodyText } : null);
    setAbHeaderImage(t?.header === "image" ? CAMPAIGN_HEADER_IMAGES[0].id : null);
    const n = placeholdersOf(t?.bodyText);
    setAbParams((prev) => Array.from({ length: n }, (_, i) => prev[i] ?? { source: i === 0 ? "first_name" : "text", text: "" }));
  }

  function setFilter(key: FilterKey, value: string) {
    setAudience((prev) => {
      const next = { ...prev };
      if (value && value !== "all") next[key] = value;
      else delete next[key];
      return next;
    });
  }

  /** Takes people out of this campaign (or brings them back). */
  function setExcluded(contactIds: string[], out: boolean) {
    if (out && (audience.exclude?.length ?? 0) + contactIds.length > MAX_EXCLUDED) {
      setAudienceMsg({ error: true, text: `Dá para tirar até ${MAX_EXCLUDED} pessoas à mão. Use um filtro para deixar de fora um grupo maior.` });
      return;
    }
    setAudienceMsg(null);
    setAudience((prev) => {
      const set = new Set(prev.exclude ?? []);
      for (const id of contactIds) {
        if (out) set.add(id);
        else set.delete(id);
      }
      const next = { ...prev };
      if (set.size > 0) next.exclude = [...set];
      else delete next.exclude;
      return next;
    });
  }

  // ---- públicos salvos ----
  const savedMatch = saved.find((a) => sameFilters(a.audience, audience)) ?? null;
  const hasFilters = Object.keys(filtersOf(audience)).length > 0;

  function applySaved(savedId: string) {
    const a = saved.find((x) => x.id === savedId);
    if (!a) return;
    setAudience((prev) => ({ ...a.audience, ...(prev.exclude ? { exclude: prev.exclude } : {}) }));
  }

  async function saveCurrentAudience() {
    if (savingAs === null) return;
    setAudienceMsg(null);
    try {
      const { audience: a } = await api<{ audience: SavedAudience }>("/api/crm/campaigns/audiences/", { method: "POST", body: { name: savingAs, audience: filtersOf(audience) } });
      setSaved((prev) => [...prev.filter((x) => x.id !== a.id), a].sort((x, y) => x.name.localeCompare(y.name, "pt-BR")));
      setSavingAs(null);
      setAudienceMsg({ error: false, text: `Público “${a.name}” salvo. Ele aparece em “Público salvo” nas próximas campanhas.` });
    } catch (e) {
      setAudienceMsg({ error: true, text: (e as Error).message });
    }
  }

  async function deleteSaved(a: SavedAudience) {
    if (!window.confirm(`Apagar o público salvo “${a.name}”? As campanhas que já usaram continuam como estão.`)) return;
    try {
      await api(`/api/crm/campaigns/audiences/${a.id}/`, { method: "DELETE" });
      setSaved((prev) => prev.filter((x) => x.id !== a.id));
      setAudienceMsg({ error: false, text: `Público “${a.name}” apagado. Os filtros continuam nesta campanha.` });
    } catch (e) {
      setAudienceMsg({ error: true, text: (e as Error).message });
    }
  }

  const missing = useMemo(() => {
    const out: string[] = [];
    if (!name.trim()) out.push("o nome");
    if (!template) out.push("o modelo");
    if (params.slice(0, paramCount).some((p) => p.source !== "first_name" && p.source !== "name" && !p.text.trim())) out.push("os textos dos campos");
    if (needsImage && !headerImage) out.push("a imagem do topo");
    if (meta?.header === "other") out.push("um modelo que o CRM consiga enviar");
    if (coldOutreach && meta && !meta.optOutButton) out.push("um modelo com botão de saída (“Não quero receber”, “Não quero” ou “Sair”)");
    if (abOn) {
      if (!abTemplate) out.push("o modelo B do teste A/B");
      else if (template && abTemplate.name === template.name && abTemplate.language === template.language && (!abNeedsImage || abHeaderImage === headerImage))
        out.push("um modelo B diferente do A");
      if (abParams.slice(0, abParamCount).some((p) => p.source !== "first_name" && p.source !== "name" && !p.text.trim())) out.push("os textos dos campos do modelo B");
      if (abNeedsImage && !abHeaderImage) out.push("a imagem do topo do modelo B");
      if (abMeta?.header === "other") out.push("um modelo B que o CRM consiga enviar");
      if (coldOutreach && abMeta && !abMeta.optOutButton) out.push("um modelo B com botão de saída");
    }
    return out;
  }, [name, template, params, paramCount, needsImage, headerImage, meta, coldOutreach, abOn, abTemplate, abParams, abParamCount, abNeedsImage, abHeaderImage, abMeta]);

  async function save(): Promise<string | null> {
    setBusy(true);
    setError(null);
    setNotice(null);
    const body = {
      name,
      templateName: template?.name ?? null,
      templateLanguage: template?.language ?? null,
      templateBody: template?.body ?? null,
      params,
      audience,
      coldOutreach,
      headerImage: needsImage ? headerImage : null,
      ab: abOn
        ? {
            templateName: abTemplate?.name ?? null,
            templateLanguage: abTemplate?.language ?? null,
            templateBody: abTemplate?.body ?? null,
            params: abParams,
            headerImage: abNeedsImage ? abHeaderImage : null,
            percent: abPercent,
            waitMinutes: abWait,
          }
        : null,
    };
    try {
      if (id) await api(`/api/crm/campaigns/${id}/`, { method: "PATCH", body });
      else {
        const r = await api<{ id: string }>("/api/crm/campaigns/", { method: "POST", body });
        setId(r.id);
        return r.id;
      }
      return id;
    } catch (e) {
      setError((e as Error).message);
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function saveDraft() {
    if (!(await save())) return;
    if (!canSend && scheduled) {
      // The server takes it off the schedule: whoever scheduled it signed off on the earlier version.
      setScheduled(null);
      setNotice("Rascunho salvo. Como a campanha mudou, o agendamento foi retirado: peça a um Administrador ou Gestor para agendar de novo.");
      return;
    }
    setNotice(
      canSend
        ? scheduled
          ? `Rascunho salvo. Continua agendada para ${dateTime(scheduled.at)}.`
          : "Rascunho salvo."
        : "Rascunho salvo. Avise um Administrador ou Gestor para disparar."
    );
  }

  /** Agendar: saved as it is now, it starts on its own at that time — sent by the server, no page open. */
  async function schedule() {
    const at = new Date(scheduleAt);
    if (Number.isNaN(at.getTime())) return setError("Escolha a data e a hora do envio.");
    const savedId = await save();
    if (!savedId) return;
    setBusy(true);
    try {
      const r = await api<{ scheduledFor: string; eligible: number }>(`/api/crm/campaigns/${savedId}/send/`, {
        method: "POST",
        body: { action: "schedule", at: at.toISOString() },
      });
      setScheduled({ at: r.scheduledFor, by: null });
      setScheduleError(null);
      setScheduling(false);
      setNotice(
        `Agendamento salvo: ${r.eligible} ${r.eligible === 1 ? "pessoa" : "pessoas"} no público agora. O servidor começa e envia sozinho; não precisa deixar o CRM aberto. Você recebe um aviso no sino quando começar e quando terminar.`
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function unschedule() {
    if (!id) return;
    setBusy(true);
    try {
      await api(`/api/crm/campaigns/${id}/send/`, { method: "POST", body: { action: "unschedule" } });
      setScheduled(null);
      setNotice("Agendamento cancelado. A campanha voltou a ser só um rascunho.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!id) return onBack();
    if (!window.confirm("Excluir este rascunho?")) return;
    try {
      await api(`/api/crm/campaigns/${id}/`, { method: "DELETE" });
      onBack();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function start() {
    const savedId = await save();
    if (!savedId) return;
    setBusy(true);
    try {
      await api(`/api/crm/campaigns/${savedId}/send/`, { method: "POST", body: { action: "start" } });
      onStarted(savedId);
    } catch (e) {
      setError((e as Error).message);
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  }

  if (!loaded) return <p className="text-[12.5px] text-crm-dim">{error ?? "Carregando campanha..."}</p>;

  return (
    <section aria-label="Montar campanha" className="space-y-4 max-w-5xl">
      <button type="button" onClick={onBack} className={CRM_LINK_BTN}>
        ← Todas as campanhas
      </button>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px] items-start">
        <div className="space-y-4 min-w-0">
          {/* 1. Nome e público */}
          <Step n={1} title="Nome e público">
            <label className="block">
              <span className={CRM_LABEL}>Nome da campanha</span>
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="Ex.: Condição de novembro · BNI" className={`${CRM_INPUT} mt-1`} />
            </label>
            <div className="mt-3 flex flex-wrap items-end gap-x-3 gap-y-1">
              <label className="block min-w-0 flex-1 basis-56">
                <span className={CRM_LABEL}>Público salvo</span>
                <select value={savedMatch?.id ?? ""} onChange={(e) => applySaved(e.target.value)} className={`${CRM_INPUT} mt-1`} aria-label="Público salvo">
                  <option value="">{saved.length ? (hasFilters ? "Filtros abaixo (não salvos)" : "Nenhum: escolha os filtros") : "Nenhum público salvo ainda"}</option>
                  {saved.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </label>
              {savedMatch && (
                <button type="button" onClick={() => void deleteSaved(savedMatch)} className={`${CRM_LINK_BTN} !text-crm-red pb-2`}>
                  Apagar público salvo
                </button>
              )}
            </div>
            <p className="mt-3 text-[12px] text-crm-dim">Quem deve receber? Deixe em “Todos” o que não importa.</p>
            <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              <FilterSelect label="Etapa do funil" value={audience.stage} onChange={(v) => setFilter("stage", v)} options={stages().map((s) => [s.id, s.label])} />
              <FilterSelect label="Origem" value={audience.source} onChange={(v) => setFilter("source", v)} options={options("source").map((s) => [s.id, s.label] as [string, string])} />
              <FilterSelect
                label="Responsável"
                value={audience.owner}
                onChange={(v) => setFilter("owner", v)}
                options={[["none", "Sem responsável"], ...team.map((m) => [m.id, m.name] as [string, string])]}
              />
              <FilterSelect label="Segmento" value={audience.segment} onChange={(v) => setFilter("segment", v)} options={facets.segments.map((s) => [s, s])} />
              <FilterSelect label="Cidade" value={audience.city} onChange={(v) => setFilter("city", v)} options={facets.cities.map((s) => [s, s])} />
              <FilterSelect
                label="Etiqueta"
                value={audience.tag}
                onChange={(v) => setFilter("tag", v)}
                options={tagGroups.flatMap((g) => g.tags.map((t) => [t.id, `${g.label}: ${t.label}`] as [string, string]))}
              />
              <label className="block min-w-0">
                <span className={CRM_LABEL}>Cadastrado a partir de</span>
                <input type="date" value={audience.createdFrom ?? ""} onChange={(e) => setFilter("createdFrom", e.target.value)} className={`${CRM_INPUT} mt-1`} />
              </label>
              <label className="block min-w-0">
                <span className={CRM_LABEL}>Cadastrado até</span>
                <input type="date" value={audience.createdTo ?? ""} onChange={(e) => setFilter("createdTo", e.target.value)} className={`${CRM_INPUT} mt-1`} />
              </label>
            </div>
            {audience.createdFrom && audience.createdTo && audience.createdFrom > audience.createdTo && (
              <p className="mt-1.5 text-[12px] text-crm-amber">A data “a partir de” é depois da data “até”: ninguém entra nesse período.</p>
            )}
            {savingAs === null ? (
              <button type="button" disabled={!hasFilters} onClick={() => setSavingAs(savedMatch?.name ?? "")} className={`${CRM_LINK_BTN} mt-2`}>
                {savedMatch ? "Salvar com outro nome" : "Salvar estes filtros como público"}
              </button>
            ) : (
              <form
                className="mt-2 flex flex-wrap items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void saveCurrentAudience();
                }}
              >
                <input
                  value={savingAs}
                  onChange={(e) => setSavingAs(e.target.value)}
                  maxLength={80}
                  autoFocus
                  aria-label="Nome do público"
                  placeholder="Ex.: Leads do BNI em Sorocaba"
                  className={`${CRM_INPUT} flex-1 basis-56 min-w-0`}
                />
                <button type="submit" disabled={!savingAs.trim()} className={CRM_BTN_PRIMARY}>
                  Salvar público
                </button>
                <button type="button" onClick={() => setSavingAs(null)} className={CRM_BTN_OUTLINE}>
                  Cancelar
                </button>
                <p className="basis-full text-[11.5px] text-crm-faint">Guarda só os filtros. Usar um nome que já existe troca os filtros dele.</p>
              </form>
            )}
            {audienceMsg && (
              <p
                role={audienceMsg.error ? "alert" : "status"}
                className={audienceMsg.error ? `${CRM_ALERT} mt-2` : "mt-2 rounded-lg border border-crm-green/30 bg-crm-green/[0.07] px-3 py-2 text-[12px] text-crm-green"}
              >
                {audienceMsg.text}
              </p>
            )}
            <AudienceMembers audience={audience} coldOutreach={coldOutreach} headerImage={audienceImage} onExclude={setExcluded} />
            {(canSend || coldOutreach) && (
              <div className={`mt-4 rounded-xl border px-3 py-2.5 ${coldOutreach ? "border-crm-amber/40 bg-crm-amber/[0.07]" : "border-crm-line"}`}>
                <label className="flex items-start gap-2 text-[13px]">
                  <input
                    type="checkbox"
                    checked={coldOutreach}
                    disabled={!canSend}
                    onChange={(e) => setColdOutreach(e.target.checked)}
                    className="mt-0.5"
                    aria-describedby="cold-outreach-help"
                  />
                  <span className="font-semibold">Prospecção fria</span>
                </label>
                <p id="cold-outreach-help" className="mt-1 text-[12px] text-crm-dim leading-relaxed">
                  Envia também para quem não tem consentimento registrado (contatos de prospecção). Continua pulando quem pediu para sair, os arquivados e quem
                  não tem telefone. O modelo precisa ter um botão de saída (<strong className="text-crm-text">“Não quero receber”</strong>, “Não quero” ou “Sair”), e quem tocar nele sai da lista na
                  hora. Denúncias derrubam a qualidade do número: comece com um grupo pequeno.
                  {!canSend && " Só Administrador e Gestor mudam esta opção."}
                </p>
              </div>
            )}
          </Step>

          {/* 2. Mensagem */}
          <Step n={2} title="Mensagem">
            {!templatesConfigured ? (
              <p className={CRM_ALERT}>Os modelos aparecem aqui depois que o WhatsApp oficial for conectado ao CRM. Até lá, dá para montar o público e salvar o rascunho.</p>
            ) : templatesError ? (
              <p className={CRM_ALERT}>{templatesError}</p>
            ) : (
              <>
                <label className="block">
                  <span className={CRM_LABEL}>Modelo aprovado pela Meta</span>
                  <select
                    value={template ? `${template.name}|${template.language}` : ""}
                    onChange={(e) => pickTemplate(e.target.value)}
                    className={`${CRM_INPUT} mt-1`}
                    aria-label="Modelo aprovado pela Meta"
                  >
                    <option value="">{templates ? "Escolha um modelo" : "Carregando modelos..."}</option>
                    {template && templates && !templates.some((t) => t.name === template.name && t.language === template.language) && (
                      <option value={`${template.name}|${template.language}`}>{template.name} (não está mais aprovado)</option>
                    )}
                    {(templates ?? []).map((t) => (
                      <option key={`${t.name}|${t.language}`} value={`${t.name}|${t.language}`}>
                        {t.name} · {t.language}
                        {t.category === "MARKETING" ? " · marketing" : t.category === "UTILITY" ? " · utilidade" : ""}
                        {t.header === "image" ? " · com imagem" : t.header === "other" ? " · topo não suportado" : ""}
                      </option>
                    ))}
                  </select>
                </label>
                {template?.body && <p className="mt-2 rounded-lg bg-crm-sunken px-3 py-2 text-[12.5px] text-crm-dim whitespace-pre-wrap">{template.body}</p>}
                {meta?.header === "other" && (
                  <p className={`${CRM_ALERT} mt-2`}>Este modelo tem no topo um vídeo, documento ou texto com variável, que o CRM ainda não envia. Escolha outro modelo.</p>
                )}
                {coldOutreach && meta && !meta.optOutButton && (
                  <p className={`${CRM_ALERT} mt-2`}>Na prospecção fria, o modelo precisa ter um botão de resposta rápida para sair (“Não quero receber”, “Não quero” ou “Sair”). Escolha outro modelo.</p>
                )}
                {needsImage && (
                  <label className="mt-3 block">
                    <span className={CRM_LABEL}>Imagem do topo</span>
                    <select
                      value={headerImage ?? ""}
                      onChange={(e) => setHeaderImage((e.target.value || null) as CampaignHeaderImage | null)}
                      className={`${CRM_INPUT} mt-1`}
                      aria-label="Imagem do topo"
                    >
                      <option value="">Escolha a imagem</option>
                      {CAMPAIGN_HEADER_IMAGES.map((h) => (
                        <option key={h.id} value={h.id}>
                          {h.label}
                        </option>
                      ))}
                    </select>
                    <span className="mt-1 block text-[11.5px] text-crm-faint">
                      {headerImage === "contato"
                        ? "Cada contato recebe a imagem que você enviou para ele. Quem não tiver imagem fica de fora."
                        : "Cada contato recebe o estudo com o nome da empresa, o segmento e a cidade dele."}{" "}
                      A prévia aparece em “Como chega”.
                    </span>
                  </label>
                )}
                {needsImage && headerImage === "contato" && <ContactImagesUploader onUploaded={() => setImagesVersion((v) => v + 1)} />}
                {/* The images can go up before a template with an image is approved (they last 30 days at Meta). */}
                {!needsImage &&
                  (showImageUploader ? (
                    <ContactImagesUploader onUploaded={() => setImagesVersion((v) => v + 1)} />
                  ) : (
                    <button type="button" onClick={() => setShowImageUploader(true)} className={`${CRM_LINK_BTN} mt-3`}>
                      Subir as imagens dos contatos (para modelos com imagem)
                    </button>
                  ))}
                {paramCount > 0 && (
                  <div className="mt-3 space-y-2">
                    <p className="text-[12px] text-crm-dim">O que vai em cada campo do modelo:</p>
                    {params.slice(0, paramCount).map((p, i) => {
                      const isName = p.source === "first_name" || p.source === "name";
                      return (
                        <div key={i} className="grid grid-cols-[2.5rem_minmax(0,1fr)] sm:grid-cols-[2.5rem_minmax(0,14rem)_minmax(0,1fr)] gap-2 items-center">
                          <span className="text-[12px] font-semibold text-crm-faint">{`{{${i + 1}}}`}</span>
                          <select
                            value={p.source}
                            onChange={(e) => setParam(i, { source: e.target.value as ParamSource })}
                            aria-label={`Campo ${i + 1}: de onde vem`}
                            className={CRM_INPUT}
                          >
                            {PARAM_SOURCES.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.label}
                              </option>
                            ))}
                          </select>
                          <input
                            value={p.text}
                            onChange={(e) => setParam(i, { text: e.target.value })}
                            maxLength={200}
                            aria-label={p.source === "text" ? `Campo ${i + 1}: texto` : `Campo ${i + 1}: texto se o dado faltar`}
                            placeholder={p.source === "text" ? "Texto" : isName ? "Texto se faltar (opcional)" : "Texto se o dado faltar"}
                            className={`${CRM_INPUT} col-start-2 sm:col-start-auto`}
                          />
                        </div>
                      );
                    })}
                  </div>
                )}
                <AbTestEditor
                  on={abOn}
                  onToggle={setAbOn}
                  templates={templates ?? []}
                  template={abTemplate}
                  onPick={pickAbTemplate}
                  meta={abMeta}
                  params={abParams}
                  paramCount={abParamCount}
                  onParam={(i, patch) => setAbParams((prev) => prev.map((p, j) => (j === i ? { ...p, ...patch } : p)))}
                  headerImage={abHeaderImage}
                  onHeaderImage={setAbHeaderImage}
                  coldOutreach={coldOutreach}
                  percent={abPercent}
                  onPercent={setAbPercent}
                  wait={abWait}
                  onWait={setAbWait}
                  eligible={pv?.eligible ?? null}
                />
              </>
            )}
          </Step>

          {/* 3. Revisão e envio */}
          <Step n={3} title="Revisar e enviar">
            {error && (
              <p className={`${CRM_ALERT} mb-3`} role="alert">
                {error}
              </p>
            )}
            {notice && (
              <p className="mb-3 rounded-lg border border-crm-green/30 bg-crm-green/[0.07] px-3 py-2 text-[12px] text-crm-green" role="status">
                {notice}
              </p>
            )}
            {pv && (
              <p className="lg:hidden mb-2 text-[13px]">
                <strong className="text-[16px]">{pv.eligible}</strong> {pv.eligible === 1 ? "pessoa vai" : "pessoas vão"} receber · {pv.matched + pv.excludedByHand - pv.eligible}{" "}
                ficam de fora (detalhes abaixo)
              </p>
            )}
            <p className="text-[12.5px] text-crm-dim leading-relaxed">
              O servidor envia em pequenos lotes: depois de começar, pode fechar o CRM. Cada mensagem de modelo é cobrada pela Meta. Quem responder{" "}
              <strong className="text-crm-text">SAIR</strong> é descadastrado na hora.
            </p>
            {scheduleError && !scheduled && (
              <p className={`${CRM_ALERT} mt-3`} role="alert">
                O agendamento anterior não saiu: {scheduleError}
              </p>
            )}
            {scheduled && !confirming && !scheduling && (
              <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-crm-accent/30 bg-crm-accent/[0.06] px-4 py-3" role="status" aria-label="Agendamento">
                <p className="min-w-0 flex-1 text-[13px]">
                  <strong>Agendada para {dateTime(scheduled.at)}</strong>
                  {scheduled.by ? ` · por ${scheduled.by}` : ""}. No horário, o servidor começa e envia sozinho, sem precisar do CRM aberto.
                </p>
                {canSend && (
                  <button type="button" disabled={busy} onClick={() => void unschedule()} className={CRM_BTN_OUTLINE}>
                    Cancelar agendamento
                  </button>
                )}
              </div>
            )}
            {scheduling ? (
              <div className="mt-3 rounded-xl border border-crm-accent/30 bg-crm-accent/[0.06] px-4 py-3 space-y-2" role="dialog" aria-label="Agendar envio">
                <p className="text-[13px] font-semibold">
                  {abOn ? `Agendar o teste A/B (“${template?.name}” × “${abTemplate?.name}”) para ${pv?.eligible ?? "…"} pessoas` : `Agendar “${template?.name}” para ${pv?.eligible ?? "…"} ${pv?.eligible === 1 ? "pessoa" : "pessoas"}`}
                </p>
                {abOn && pv && <AbSplitNote eligible={pv.eligible} percent={abPercent} wait={abWait} />}
                <label className="block max-w-xs">
                  <span className={CRM_LABEL}>Começar em</span>
                  <input
                    type="datetime-local"
                    value={scheduleAt}
                    onChange={(e) => setScheduleAt(e.target.value)}
                    aria-label="Data e hora do envio"
                    className={`${CRM_INPUT} mt-1`}
                  />
                </label>
                <p className="text-[12px] text-crm-dim">
                  No horário, o servidor confere tudo de novo (modelo aprovado, imagens, quem pediu para sair) e envia sozinho, com o seu nome, sem precisar do CRM aberto.
                  O público é o desta tela no momento do envio.
                </p>
                {coldOutreach && <p className="text-[12px] text-crm-amber">Prospecção fria: inclui contatos sem consentimento registrado. Fica registrado na auditoria com o seu nome.</p>}
                <div className="flex flex-wrap gap-2">
                  <button type="button" disabled={busy || !scheduleAt} onClick={() => void schedule()} className={CRM_BTN_PRIMARY}>
                    {busy ? "Agendando..." : "Confirmar agendamento"}
                  </button>
                  <button type="button" disabled={busy} onClick={() => setScheduling(false)} className={CRM_BTN_OUTLINE}>
                    Voltar
                  </button>
                </div>
              </div>
            ) : confirming ? (
              <div className="mt-3 rounded-xl border border-crm-accent/30 bg-crm-accent/[0.06] px-4 py-3" role="alertdialog" aria-label="Confirmar envio">
                <p className="text-[13px] font-semibold">
                  {abOn
                    ? `Começar o teste A/B (“${template?.name}” × “${abTemplate?.name}”) para ${pv?.eligible ?? "…"} pessoas agora?`
                    : `Enviar “${template?.name}” para ${pv?.eligible ?? "…"} ${pv?.eligible === 1 ? "pessoa" : "pessoas"} agora?`}
                </p>
                {abOn && pv && <AbSplitNote eligible={pv.eligible} percent={abPercent} wait={abWait} />}
                <p className="text-[12px] text-crm-dim mt-0.5">Depois de começar, a mensagem e o público não mudam mais. Dá para pausar ou cancelar.</p>
                {coldOutreach && (
                  <p className="text-[12px] text-crm-amber mt-1">
                    Prospecção fria: inclui contatos sem consentimento registrado. O disparo fica registrado na auditoria com o seu nome.
                  </p>
                )}
                <div className="mt-2 flex flex-wrap gap-2">
                  <button type="button" disabled={busy} onClick={() => void start()} className={CRM_BTN_PRIMARY}>
                    {busy ? "Começando..." : "Confirmar e enviar"}
                  </button>
                  <button type="button" disabled={busy} onClick={() => setConfirming(false)} className={CRM_BTN_OUTLINE}>
                    Voltar
                  </button>
                </div>
              </div>
            ) : (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button type="button" disabled={busy || !name.trim()} onClick={() => void saveDraft()} className={CRM_BTN_OUTLINE}>
                  Salvar rascunho
                </button>
                {canSend && (
                  <button
                    type="button"
                    disabled={busy || missing.length > 0 || !pv || previewStale || pv.eligible === 0}
                    onClick={() => setConfirming(true)}
                    className={CRM_BTN_PRIMARY}
                  >
                    Enviar agora
                  </button>
                )}
                {canSend && (
                  <button
                    type="button"
                    disabled={busy || missing.length > 0 || !pv || previewStale || pv.eligible === 0}
                    onClick={() => {
                      setError(null);
                      setScheduling(true);
                    }}
                    className={CRM_BTN_OUTLINE}
                  >
                    {scheduled ? "Mudar agendamento" : "Agendar envio"}
                  </button>
                )}
                <button type="button" onClick={() => void remove()} className={`${CRM_LINK_BTN} !text-crm-red ml-auto`}>
                  {id ? "Excluir rascunho" : "Descartar"}
                </button>
                {missing.length > 0 && <p className="basis-full text-[11.5px] text-crm-faint">Falta preencher {missing.join(", ")}.</p>}
                {!canSend && <p className="basis-full text-[11.5px] text-crm-faint">Seu perfil monta campanhas; o disparo é feito por um Administrador ou Gestor.</p>}
              </div>
            )}
          </Step>
        </div>

        {/* Who receives it — always in view */}
        <aside aria-label="Quem vai receber" className="rounded-2xl border border-crm-line bg-crm-card shadow-[var(--crm-shadow)] p-4 lg:sticky lg:top-20 space-y-3">
          <div>
            <p className={CRM_LABEL}>Vão receber</p>
            <p className={`crm-display text-[34px] leading-none mt-1 ${previewStale ? "opacity-50" : ""}`} aria-live="polite">
              {pv ? pv.eligible : "…"}
            </p>
            {pv && (
              <p className="text-[12px] text-crm-dim mt-1">
                de {pv.matched + pv.excludedByHand} {pv.matched + pv.excludedByHand === 1 ? "contato" : "contatos"} no filtro
              </p>
            )}
          </div>
          {pv && (pv.excluded.length > 0 || pv.excludedByHand > 0) && (
            <div>
              <p className={CRM_LABEL}>Ficam de fora</p>
              <ul className="mt-1 space-y-0.5 text-[12.5px]">
                {pv.excludedByHand > 0 && (
                  <li className="flex justify-between gap-2">
                    <span className="text-crm-dim">Tirados por você</span>
                    <span className="font-semibold tabular-nums">{pv.excludedByHand}</span>
                  </li>
                )}
                {pv.excluded.map((e) => (
                  <li key={e.reason} className="flex justify-between gap-2">
                    <span className="text-crm-dim">{e.label}</span>
                    <span className="font-semibold tabular-nums">{e.count}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {pv && pv.sample.length > 0 && template?.body && (
            <div>
              <p className={CRM_LABEL}>Como chega</p>
              <ul className="mt-1.5 space-y-2">
                {pv.sample.slice(0, 2).map((s) => (
                  <li key={s.contactId}>
                    <p className="text-[11px] text-crm-faint">Para {s.name}</p>
                    <div className="mt-0.5 rounded-xl rounded-tr-sm bg-crm-accent/[0.09] px-3 py-2 text-[12.5px]">
                      {needsImage && headerImage && (
                        // eslint-disable-next-line @next/next/no-img-element -- drawn per contact by the CRM, or the one uploaded for them
                        <img
                          src={
                            headerImage === "contato"
                              ? `/api/crm/contacts/${encodeURIComponent(s.contactId)}/campaign-image/?v=${imagesVersion}`
                              : `/api/crm/campaigns/estudo/${encodeURIComponent(s.contactId)}/`
                          }
                          alt={headerImage === "contato" ? `Imagem de ${s.name}` : `Estudo exclusivo de ${s.name}`}
                          loading="lazy"
                          className="mb-2 w-full rounded-lg border border-crm-line"
                        />
                      )}
                      <p className="whitespace-pre-wrap break-words">{s.message}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {pv && pv.eligible === 0 && (
            <p className="text-[12px] text-crm-amber">
              Ninguém deste filtro pode receber.{" "}
              {coldOutreach ? "Confira quem pediu para sair ou está sem telefone." : "Confira o consentimento dos contatos (ou use a prospecção fria)."}
            </p>
          )}
          {!template && <p className="text-[12px] text-crm-faint">Escolha o modelo para ver como a mensagem chega.</p>}
        </aside>
      </div>
    </section>
  );
}

type ImageMatchRow = { file: string; contactId: string; contactName: string; hadImage: boolean };

/**
 * "Imagem de cada contato": pick the folder of ready-made images ("0001 -
 * Empresa.png"), see which contact each belongs to, then send them to Meta,
 * four at a time, with the page open. Files that match nobody are listed.
 */
function ContactImagesUploader({ onUploaded }: { onUploaded: () => void }) {
  const [files, setFiles] = useState<Map<string, File> | null>(null);
  const [plan, setPlan] = useState<{ matches: ImageMatchRow[]; unmatched: string[] } | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number; failed: { file: string; error: string }[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const filesInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const cancelled = useRef(false);

  async function choose(list: FileList | null) {
    if (!list || list.length === 0) return;
    const images = [...list].filter((f) => /\.(jpe?g|png)$/i.test(f.name));
    if (images.length === 0) return setError("Nenhuma imagem JPG ou PNG nessa seleção.");
    setError(null);
    setPlan(null);
    setProgress(null);
    setBusy(true);
    try {
      const byName = new Map(images.map((f) => [f.name, f]));
      setFiles(byName);
      setPlan(await api<{ matches: ImageMatchRow[]; unmatched: string[] }>("/api/crm/campaigns/images/match/", { method: "POST", body: { files: [...byName.keys()] } }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function upload() {
    if (!plan || !files) return;
    cancelled.current = false;
    const queue = [...plan.matches];
    const total = queue.length;
    let done = 0;
    const failed: { file: string; error: string }[] = [];
    setProgress({ done, total, failed });
    setBusy(true);
    const worker = async () => {
      for (let m = queue.shift(); m && !cancelled.current; m = queue.shift()) {
        const file = files.get(m.file);
        if (file) {
          if (file.size > 4 * 1024 * 1024) failed.push({ file: m.file, error: "Grande demais (limite de 4 MB)." });
          else {
            const form = new FormData();
            form.set("file", file);
            const res = await fetch(`/api/crm/contacts/${encodeURIComponent(m.contactId)}/campaign-image/`, { method: "POST", body: form }).catch(() => null);
            if (!res?.ok) {
              const body = (await res?.json().catch(() => null)) as { error?: string } | null;
              failed.push({ file: m.file, error: body?.error ?? "Não foi possível enviar." });
            }
          }
        }
        done += 1;
        setProgress({ done, total, failed: [...failed] });
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    setBusy(false);
    onUploaded();
  }

  const uploading = busy && progress !== null && progress.done < progress.total;
  return (
    <div className="mt-3 rounded-xl border border-crm-line px-3 py-3 space-y-2" aria-label="Imagens dos contatos">
      <p className="text-[12.5px] text-crm-dim leading-relaxed">
        Escolha a pasta com as imagens prontas (JPG ou PNG, até 4 MB). Cada arquivo é ligado ao contato pelo nome da empresa no nome do arquivo, como
        “0001 - Nome da Empresa.png”. As imagens vão direto para a Meta, que as guarda por 30 dias.
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} onClick={() => folderInput.current?.click()} className={CRM_BTN_OUTLINE}>
          Escolher a pasta
        </button>
        <button type="button" disabled={busy} onClick={() => filesInput.current?.click()} className={CRM_BTN_OUTLINE}>
          Escolher imagens
        </button>
        <input
          ref={folderInput}
          type="file"
          className="hidden"
          aria-label="Pasta de imagens"
          {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
          onChange={(e) => {
            void choose(e.target.files);
            e.target.value = "";
          }}
        />
        <input
          ref={filesInput}
          type="file"
          multiple
          accept=".jpg,.jpeg,.png"
          className="hidden"
          aria-label="Imagens dos contatos"
          onChange={(e) => {
            void choose(e.target.files);
            e.target.value = "";
          }}
        />
      </div>
      {error && (
        <p className={CRM_ALERT} role="alert">
          {error}
        </p>
      )}
      {busy && !progress && <p className="text-[12px] text-crm-dim">Conferindo os nomes dos arquivos...</p>}
      {plan && !progress && (
        <div className="space-y-2" role="status">
          <p className="text-[13px]">
            <strong>{plan.matches.length}</strong> {plan.matches.length === 1 ? "imagem encontrou o contato" : "imagens encontraram o contato"}
            {plan.unmatched.length > 0 && (
              <>
                {" "}
                · <strong className="text-crm-amber">{plan.unmatched.length}</strong> sem contato
              </>
            )}
            {plan.matches.some((m) => m.hadImage) && (
              <span className="text-crm-dim"> · {plan.matches.filter((m) => m.hadImage).length} já tinham imagem e vão ser trocadas</span>
            )}
          </p>
          {plan.unmatched.length > 0 && (
            <details className="text-[12px] text-crm-dim">
              <summary className="cursor-pointer">Ver as que não encontraram contato</summary>
              <ul className="mt-1 max-h-40 overflow-y-auto list-disc pl-5">
                {plan.unmatched.slice(0, 200).map((f) => (
                  <li key={f} className="break-all">
                    {f}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {plan.matches.length > 0 && (
            <button type="button" onClick={() => void upload()} className={CRM_BTN_PRIMARY}>
              Enviar {plan.matches.length} {plan.matches.length === 1 ? "imagem" : "imagens"}
            </button>
          )}
        </div>
      )}
      {progress && (
        <div className="space-y-1.5" role="status" aria-live="polite">
          <p className="text-[13px]">
            {uploading ? "Enviando" : "Enviadas"} <strong>{progress.done - progress.failed.length}</strong> de {progress.total}
            {progress.failed.length > 0 && <span className="text-crm-red"> · {progress.failed.length} com erro</span>}
            {uploading && <span className="text-crm-dim"> · deixe esta página aberta</span>}
          </p>
          <div className="h-2 rounded-full bg-crm-sunken overflow-hidden" role="progressbar" aria-label="Envio das imagens" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done}>
            <div className="h-full rounded-full bg-crm-accent transition-[width] duration-300" style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} />
          </div>
          {uploading && (
            <button type="button" onClick={() => (cancelled.current = true)} className={CRM_LINK_BTN}>
              Parar
            </button>
          )}
          {progress.failed.length > 0 && !uploading && (
            <details className="text-[12px] text-crm-dim" open>
              <summary className="cursor-pointer">Ver os erros</summary>
              <ul className="mt-1 max-h-40 overflow-y-auto list-disc pl-5">
                {progress.failed.slice(0, 200).map((f) => (
                  <li key={f.file} className="break-all">
                    {f.file}: {f.error}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * "Quem vai receber": everyone the filters would send to, searchable, with a
 * way to take someone out of this campaign (and bring them back). Opens on
 * demand; the list only reloads when the filters or the search change.
 */
function AudienceMembers({
  audience,
  coldOutreach,
  headerImage,
  onExclude,
}: {
  audience: CampaignAudience;
  coldOutreach: boolean;
  headerImage: CampaignHeaderImage | null;
  onExclude: (contactIds: string[], out: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [data, setData] = useState<{ key: string; rows: AudienceMember[]; total: number; page: number; pageSize: number } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const excluded = useMemo(() => new Set(audience.exclude ?? []), [audience.exclude]);
  const key = JSON.stringify({ filters: filtersOf(audience), q: q.trim(), coldOutreach, headerImage });

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const { filters, q: search, coldOutreach: cold, headerImage: img } = JSON.parse(key) as { filters: CampaignAudience; q: string; coldOutreach: boolean; headerImage: string | null };
    const timer = setTimeout(() => {
      api<{ rows: AudienceMember[]; total: number; page: number; pageSize: number }>("/api/crm/campaigns/preview/list/", {
        method: "POST",
        body: { audience: filters, q: search, page: 1, coldOutreach: cold, headerImage: img },
      })
        .then((d) => {
          if (cancelled) return;
          setError(null);
          setData({ key, ...d });
        })
        .catch((e: Error) => !cancelled && setError(e.message));
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, key]);

  async function more() {
    if (!data) return;
    setLoadingMore(true);
    try {
      const { filters, q: search, coldOutreach: cold, headerImage: img } = JSON.parse(data.key) as { filters: CampaignAudience; q: string; coldOutreach: boolean; headerImage: string | null };
      const d = await api<{ rows: AudienceMember[]; total: number; page: number; pageSize: number }>("/api/crm/campaigns/preview/list/", {
        method: "POST",
        body: { audience: filters, q: search, page: data.page + 1, coldOutreach: cold, headerImage: img },
      });
      setData((prev) => (prev && prev.key === data.key ? { ...prev, rows: [...prev.rows, ...d.rows], page: d.page, total: d.total } : prev));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoadingMore(false);
    }
  }

  const stale = data?.key !== key;
  return (
    <div className="mt-4 border-t border-crm-line pt-3">
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className={CRM_LINK_BTN}>
        {open ? "Esconder a lista" : "Ver a lista de quem vai receber"}
        {excluded.size > 0 && ` · ${excluded.size} ${excluded.size === 1 ? "tirado" : "tirados"} por você`}
      </button>
      {open && (
        <div role="region" aria-label="Lista de destinatários" className="mt-2">
          <div className="flex flex-wrap items-center gap-2">
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar por nome, empresa ou telefone" aria-label="Buscar na lista" className={`${CRM_INPUT} flex-1 basis-56 min-w-0`} />
            {excluded.size > 0 && (
              <button type="button" onClick={() => onExclude([...excluded], false)} className={CRM_LINK_BTN}>
                Incluir todos de volta
              </button>
            )}
          </div>
          {error && <p className={`${CRM_ALERT} mt-2`}>{error}</p>}
          {!data && !error && <p className="mt-2 text-[12px] text-crm-dim">Carregando...</p>}
          {data && (
            <div className={stale ? "opacity-60" : undefined}>
              <p className="mt-2 text-[12px] text-crm-dim">
                {data.total} {data.total === 1 ? "pessoa pode" : "pessoas podem"} receber{q.trim() ? " nesta busca" : ""}. Quem você tirar fica fora só desta campanha.
              </p>
              {data.rows.length === 0 ? (
                <p className="mt-2 text-[12px] text-crm-faint">Ninguém aqui.</p>
              ) : (
                <ul className="mt-1 divide-y divide-crm-line max-h-80 overflow-y-auto pr-1">
                  {data.rows.map((m) => {
                    const out = excluded.has(m.id);
                    const sub = [m.company, m.ownerName ? `com ${m.ownerName}` : null].filter(Boolean).join(" · ");
                    return (
                      <li key={m.id} className="flex items-center gap-3 py-1.5">
                        <span className="min-w-0 flex-1">
                          <span className={`block truncate text-[13px] font-medium ${out ? "line-through text-crm-faint" : ""}`}>{m.name}</span>
                          {sub && <span className="block truncate text-[11.5px] text-crm-faint">{sub}</span>}
                        </span>
                        <button
                          type="button"
                          onClick={() => onExclude([m.id], !out)}
                          aria-label={out ? `Incluir ${m.name} de volta` : `Tirar ${m.name} da campanha`}
                          className={`${CRM_LINK_BTN} shrink-0 ${out ? "" : "!text-crm-red"}`}
                        >
                          {out ? "Incluir de volta" : "Tirar"}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              {data.rows.length < data.total && (
                <button type="button" disabled={loadingMore || stale} onClick={() => void more()} className={`${CRM_LINK_BTN} mt-2`}>
                  {loadingMore ? "Carregando..." : `Mostrar mais (${data.total - data.rows.length})`}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-2xl border border-crm-line bg-crm-card shadow-[var(--crm-shadow)] p-4 sm:p-5">
      <h2 className="flex items-center gap-2 text-[14px] font-semibold mb-3">
        <span className="h-6 w-6 shrink-0 rounded-full bg-crm-navy text-white text-[12px] inline-flex items-center justify-center" aria-hidden="true">
          {n}
        </span>
        {title}
      </h2>
      {children}
    </div>
  );
}

function FilterSelect({ label, value, onChange, options }: { label: string; value: string | undefined; onChange: (v: string) => void; options: [string, string][] }) {
  return (
    <label className="block min-w-0">
      <span className={CRM_LABEL}>{label}</span>
      <select value={value ?? "all"} onChange={(e) => onChange(e.target.value)} className={`${CRM_INPUT} mt-1`} aria-label={label}>
        <option value="all">Todos</option>
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </label>
  );
}

// ---------------- results ----------------

function CampaignResults({
  id,
  canSend,
  autoSend,
  onBack,
  onOpenContact,
}: {
  id: string;
  canSend: boolean;
  autoSend: boolean;
  onBack: () => void;
  onOpenContact: (contactId: string) => void;
}) {
  const [campaign, setCampaign] = useState<CampaignDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [version, setVersion] = useState(0);
  const stopRef = useRef(false);
  const autoStarted = useRef(false);

  useEffect(() => {
    let cancelled = false;
    api<{ campaign: CampaignDetail }>(`/api/crm/campaigns/${id}/`)
      .then((d) => !cancelled && setCampaign(d.campaign))
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [id, version]);

  // Sends batch after batch while the campaign is "enviando" and this page is open.
  const runSending = useCallback(async () => {
    if (!canSend) return;
    stopRef.current = false;
    setSending(true);
    setError(null);
    try {
      for (;;) {
        if (stopRef.current) break;
        const r = await api<{ status: CampaignStatus; counts: CampaignCounts; pauseReason: string | null; sentNow: number }>(`/api/crm/campaigns/${id}/send/`, {
          method: "POST",
          body: { action: "batch" },
        });
        setCampaign((c) => (c ? { ...c, status: r.status, counts: r.counts, pauseReason: r.pauseReason } : c));
        // Teste A/B waiting for its winner: nothing to send from here (the server releases the rest).
        if (r.status !== "enviando" || (r.sentNow === 0 && r.counts.pending === 0)) break;
      }
    } catch (e) {
      setError(`${(e as Error).message} Nesta página o envio parou, mas o servidor continua sozinho, a cada minuto.`);
    } finally {
      setSending(false);
      setVersion((v) => v + 1);
    }
  }, [canSend, id]);

  // Right after "Confirmar e enviar" the batches start on their own.
  useEffect(() => {
    if (!autoSend || autoStarted.current || !campaign || campaign.status !== "enviando" || !canSend) return;
    autoStarted.current = true;
    const t = setTimeout(() => void runSending(), 0);
    return () => clearTimeout(t);
  }, [autoSend, campaign, canSend, runSending]);

  // The server keeps sending with this page closed or not: when this page isn't the one sending, show its progress.
  const serverSending = campaign?.status === "enviando" && !sending;
  // Teste A/B waiting for its winner: a look a minute is enough.
  const abWaiting = Boolean(campaign && campaign.counts.pending === 0 && campaign.counts.waiting > 0);
  useEffect(() => {
    if (!serverSending) return;
    // Only while the tab is visible (no need to follow it from the background).
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") setVersion((v) => v + 1);
    }, abWaiting ? 60_000 : 10_000);
    return () => clearInterval(timer);
  }, [serverSending, abWaiting]);
  useEffect(
    () => () => {
      stopRef.current = true;
    },
    []
  );

  async function act(action: "pause" | "resume" | "cancel") {
    if (action === "cancel" && !window.confirm("Cancelar a campanha? Quem ainda não recebeu não vai receber.")) return;
    stopRef.current = true;
    try {
      const r = await api<{ status: CampaignStatus; counts: CampaignCounts; pauseReason: string | null }>(`/api/crm/campaigns/${id}/send/`, {
        method: "POST",
        body: { action },
      });
      setCampaign((c) => (c ? { ...c, status: r.status, counts: r.counts, pauseReason: r.pauseReason } : c));
      setVersion((v) => v + 1);
      if (action === "resume") void runSending();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (!campaign) return <p className="text-[12.5px] text-crm-dim">{error ?? "Carregando campanha..."}</p>;
  const k = campaign.counts;
  const toSend = k.audience - k.skipped;
  const done = toSend - k.pending - k.waiting;
  const progress = toSend > 0 ? done / toSend : 1;

  return (
    <section aria-label={`Campanha ${campaign.name}`} className="space-y-4 max-w-5xl">
      <button type="button" onClick={onBack} className={CRM_LINK_BTN}>
        ← Todas as campanhas
      </button>

      <div className="rounded-2xl border border-crm-line bg-crm-card shadow-[var(--crm-shadow)] p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 className="crm-display text-[18px] min-w-0 break-words">{campaign.name}</h2>
          <StatusPill status={campaign.status} />
          {campaign.coldOutreach && <ColdBadge />}
          <span className="text-[11.5px] text-crm-faint sm:ml-auto">
            {campaign.startedAt && `Enviada em ${dateTime(campaign.startedAt)}${campaign.startedByName ? ` por ${campaign.startedByName}` : ""}`}
          </span>
        </div>

        {(campaign.status === "enviando" || campaign.status === "pausada") && (
          <div>
            <div className="flex justify-between text-[12px] text-crm-dim mb-1">
              <span>
                {done} de {toSend}
                {campaign.status === "enviando" ? " · enviando pelo servidor: pode fechar esta página" : ""}
              </span>
              <span className="tabular-nums">{Math.round(progress * 100)}%</span>
            </div>
            <div
              className="h-2 rounded-full bg-crm-sunken overflow-hidden"
              role="progressbar"
              aria-label="Progresso do envio"
              aria-valuemin={0}
              aria-valuemax={toSend}
              aria-valuenow={done}
            >
              <div className="h-full rounded-full bg-crm-accent transition-[width] duration-300" style={{ width: `${progress * 100}%` }} />
            </div>
          </div>
        )}
        {campaign.pauseReason && campaign.status === "pausada" && <p className="text-[12.5px] text-crm-amber">{campaign.pauseReason}</p>}
        {campaign.ab && campaign.abResults && <AbResults campaign={campaign} />}
        {error && (
          <p className={CRM_ALERT} role="alert">
            {error}
          </p>
        )}

        {canSend && (campaign.status === "enviando" || campaign.status === "pausada") && (
          <div className="flex flex-wrap gap-2">
            {campaign.status === "enviando" && !sending && (
              <button type="button" onClick={() => void runSending()} className={CRM_BTN_PRIMARY}>
                Continuar envio
              </button>
            )}
            {campaign.status === "enviando" && (
              <button type="button" onClick={() => void act("pause")} className={CRM_BTN_OUTLINE}>
                Pausar
              </button>
            )}
            {campaign.status === "pausada" && (
              <button type="button" onClick={() => void act("resume")} className={CRM_BTN_PRIMARY}>
                Continuar
              </button>
            )}
            <button type="button" onClick={() => void act("cancel")} className={`${CRM_BTN_OUTLINE} !text-crm-red`}>
              Cancelar campanha
            </button>
          </div>
        )}
        {!canSend && campaign.status === "enviando" && !sending && <p className="text-[12px] text-crm-faint">O envio continua quando um Administrador ou Gestor abrir esta campanha.</p>}
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2" role="region" aria-label="Resultados da campanha">
        <Num label="Enviadas" value={k.sent} note={`de ${toSend} que podiam receber`} />
        <Num label="Entregues" value={k.delivered} note={`${pctOf(k.delivered, k.sent)} das enviadas`} />
        <Num label="Lidas" value={k.read} note={`${pctOf(k.read, k.sent)} das enviadas`} />
        <Num label="Responderam" value={k.replied} note="pessoas, em até 3 dias" />
        <Num
          label="Só mensagem automática"
          value={k.autoReplied}
          note={`${pctOf(k.autoReplied, k.sent)} das enviadas · robô ou ausência, sem resposta de uma pessoa`}
          tone={k.autoReplied > 0 ? "text-crm-amber" : undefined}
        />
        <Num label="Interessados" value={k.interested} note="responderam com interesse" tone={k.interested > 0 ? "text-crm-green" : undefined} />
        <Num label="Viraram oportunidade" value={k.newDeals} note="em até 30 dias" />
        <Num label="Pediram para sair" value={k.optedOut} tone={k.optedOut > 0 ? "text-crm-amber" : undefined} />
        <Num label="Falharam" value={k.failed} tone={k.failed > 0 ? "text-crm-red" : undefined} />
        <Num label="Ficaram de fora" value={k.skipped} note="sem consentimento, descadastrados..." />
      </div>
      {(campaign.audience.exclude?.length ?? 0) > 0 && (
        <p className="text-[12px] text-crm-faint -mt-2">
          Antes do envio, {campaign.audience.exclude!.length} {campaign.audience.exclude!.length === 1 ? "pessoa foi tirada" : "pessoas foram tiradas"} à mão desta campanha.
        </p>
      )}

      {campaign.templateBody && (
        <div className="rounded-2xl border border-crm-line bg-crm-card shadow-[var(--crm-shadow)] p-4">
          <p className={CRM_LABEL}>
            Mensagem · modelo {campaign.templateName}
            {campaign.headerImage === "contato" ? " · com a imagem de cada contato no topo" : campaign.headerImage ? " · com o Estudo exclusivo no topo" : ""}
          </p>
          <p className="mt-1.5 text-[12.5px] text-crm-dim whitespace-pre-wrap">{campaign.templateBody}</p>
          {campaign.ab && (
            <>
              <p className={`${CRM_LABEL} mt-3`}>
                Modelo B do teste A/B · {campaign.ab.templateName}
                {campaign.ab.headerImage === "contato" ? " · com a imagem de cada contato no topo" : campaign.ab.headerImage ? " · com o Estudo exclusivo no topo" : ""}
              </p>
              {campaign.ab.templateBody && <p className="mt-1.5 text-[12.5px] text-crm-dim whitespace-pre-wrap">{campaign.ab.templateBody}</p>}
            </>
          )}
        </div>
      )}

      <div className="rounded-2xl border border-crm-line bg-crm-card shadow-[var(--crm-shadow)] overflow-x-auto">
        <table className="w-full text-[13px]">
          <caption className="sr-only">Quem recebeu</caption>
          <thead className="border-b border-crm-line">
            <tr>
              <th className={CRM_TH}>Contato</th>
              {campaign.ab && <th className={CRM_TH}>Modelo</th>}
              <th className={CRM_TH}>Situação</th>
              <th className={CRM_TH}>Detalhe</th>
              <th className={CRM_TH}>Respondeu</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-crm-line">
            {campaign.recipients.map((r) => (
              <tr key={r.contactId}>
                <td className={CRM_TD}>
                  <button type="button" onClick={() => onOpenContact(r.contactId)} className="font-semibold text-left hover:text-crm-accent">
                    {r.name}
                  </button>
                </td>
                {campaign.ab && (
                  <td className={`${CRM_TD} whitespace-nowrap text-[12px] text-crm-dim`}>
                    {r.variant === "a" ? "A" : r.variant === "b" ? "B" : r.variant === "resto" ? (campaign.ab.winner ? `${campaign.ab.winner.toUpperCase()} (vencedor)` : "Vencedor") : "—"}
                  </td>
                )}
                <td className={`${CRM_TD} whitespace-nowrap`}>
                  <span className={r.status === "falhou" ? "text-crm-red" : r.status === "pulada" ? "text-crm-faint" : ""}>
                    {r.status === "enviada" && r.messageStatus ? DELIVERY_LABEL[r.messageStatus] ?? RECIPIENT_LABEL[r.status] : RECIPIENT_LABEL[r.status]}
                  </span>
                </td>
                <td className={`${CRM_TD} text-crm-dim text-[12px]`}>{r.detail ?? (r.sentAt ? dateTime(r.sentAt) : "—")}</td>
                <td className={`${CRM_TD} text-[12px] whitespace-nowrap`}>
                  {r.interested ? (
                    <span className="text-crm-green font-semibold">Sim · interessado</span>
                  ) : r.replied ? (
                    <span className="text-crm-green font-semibold">Sim</span>
                  ) : r.autoReplied ? (
                    <span className="text-crm-faint" title="O WhatsApp dele respondeu sozinho (saudação, ausência, robô): não conta como resposta">
                      Resposta automática
                    </span>
                  ) : (
                    <span className="text-crm-faint">—</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Teste A/B on the campaign's page: where the test is, and A × B side by side. */
function AbResults({ campaign }: { campaign: CampaignDetail }) {
  const ab = campaign.ab!;
  const r = campaign.abResults!;
  const testing = r.a.recipients + r.b.recipients - (r.a.sent + r.a.failed + r.a.skipped) - (r.b.sent + r.b.failed + r.b.skipped) > 0;
  const rows: [string, (v: AbVariantCounts) => string][] = [
    ["Receberam o teste", (v) => String(v.recipients)],
    ["Enviadas", (v) => String(v.sent)],
    ["Lidas", (v) => `${v.read} (${pctOf(v.read, v.sent)})`],
    ["Responderam e seguiram a conversa", (v) => `${v.replies} (${pctOf(v.replies, v.sent)})`],
    ["Pediram para sair", (v) => String(v.optedOut)],
  ];
  return (
    <div className="rounded-xl border border-crm-accent/30 bg-crm-accent/[0.05] px-4 py-3 space-y-2" role="region" aria-label="Teste A/B">
      <p className="text-[13px]">
        <strong>Teste A/B</strong> · {ab.percent}% para cada modelo ·{" "}
        {ab.winner ? (
          <span className="text-crm-green font-semibold">venceu o modelo {ab.winner.toUpperCase()}</span>
        ) : testing ? (
          <>enviando o teste; o vencedor sai {ab.waitMinutes} min depois do último envio</>
        ) : r.decideAt ? (
          <>teste enviado; o vencedor é escolhido às {dateTime(r.decideAt)}</>
        ) : (
          <>aguardando</>
        )}
        {!ab.winner && r.waiting > 0 && <> e vai para os outros {r.waiting}</>}
      </p>
      {ab.decisionText && <p className="text-[12.5px] text-crm-dim">{ab.decisionText}</p>}
      <div className="overflow-x-auto">
        <table className="w-full text-[12.5px]">
          <caption className="sr-only">Modelo A × modelo B</caption>
          <thead>
            <tr className="text-left text-crm-faint">
              <th className="py-1 pr-3 font-medium"></th>
              <th className="py-1 pr-3 font-medium">A · {campaign.templateName}</th>
              <th className="py-1 pr-3 font-medium">B · {ab.templateName}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([label, f]) => (
              <tr key={label} className="border-t border-crm-line/60">
                <td className="py-1 pr-3 text-crm-dim">{label}</td>
                <td className={`py-1 pr-3 tabular-nums ${ab.winner === "a" ? "font-semibold" : ""}`}>{f(r.a)}</td>
                <td className={`py-1 pr-3 tabular-nums ${ab.winner === "b" ? "font-semibold" : ""}`}>{f(r.b)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {ab.winner && r.rest.recipients > 0 && (
        <p className="text-[12px] text-crm-dim">
          Resto da base com o modelo {ab.winner.toUpperCase()}: {r.rest.sent} de {r.rest.recipients} enviadas · {r.rest.replies} seguiram a conversa · {r.rest.optedOut} pediram para sair.
        </p>
      )}
    </div>
  );
}

/** How the audience splits in a Teste A/B (before it starts). */
function AbSplitNote({ eligible, percent, wait }: { eligible: number; percent: number; wait: number }) {
  const size = eligible < 2 ? 0 : Math.min(Math.floor(eligible / 2), Math.max(1, Math.round((eligible * percent) / 100)));
  return (
    <p className="text-[12px] text-crm-dim mt-1">
      {size > 0
        ? `Sorteio: ${size} recebem o modelo A e ${size} o modelo B agora; os outros ${eligible - size * 2} recebem o vencedor ${wait} min depois do último envio do teste, sozinho, sem precisar do CRM aberto.`
        : "O teste A/B precisa de pelo menos 2 pessoas que possam receber."}
    </p>
  );
}

/** Teste A/B in the campaign editor: model B, its fields and image, the share for each model and the wait. */
function AbTestEditor({
  on,
  onToggle,
  templates,
  template,
  onPick,
  meta,
  params,
  paramCount,
  onParam,
  headerImage,
  onHeaderImage,
  coldOutreach,
  percent,
  onPercent,
  wait,
  onWait,
  eligible,
}: {
  on: boolean;
  onToggle: (v: boolean) => void;
  templates: CrmTemplate[];
  template: { name: string; language: string; body: string | null } | null;
  onPick: (value: string) => void;
  meta: CrmTemplate | null;
  params: CampaignParam[];
  paramCount: number;
  onParam: (i: number, patch: Partial<CampaignParam>) => void;
  headerImage: CampaignHeaderImage | null;
  onHeaderImage: (v: CampaignHeaderImage | null) => void;
  coldOutreach: boolean;
  percent: number;
  onPercent: (v: number) => void;
  wait: number;
  onWait: (v: number) => void;
  eligible: number | null;
}) {
  const clamp = (v: string, lim: { min: number; max: number; default: number }) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.min(lim.max, Math.max(lim.min, n)) : lim.default;
  };
  return (
    <div className="mt-4 rounded-xl border border-crm-line px-3.5 py-3">
      <label className="flex items-start gap-2.5 text-[13px] cursor-pointer">
        <input type="checkbox" checked={on} onChange={(e) => onToggle(e.target.checked)} className="mt-0.5" />
        <span>
          <span className="font-semibold">Teste A/B</span>
          <span className="block text-[12px] text-crm-dim leading-relaxed">
            Compara este modelo (A) com outro (B) numa parte do público. Depois da espera, o modelo com mais respostas que seguem a conversa vai sozinho
            para o resto (quem pede para sair não conta; se empatar, ganha o que teve menos pedidos para sair).
          </span>
        </span>
      </label>
      {on && (
        <div className="mt-3 space-y-3">
          <label className="block">
            <span className={CRM_LABEL}>Modelo B</span>
            <select
              value={template ? `${template.name}|${template.language}` : ""}
              onChange={(e) => onPick(e.target.value)}
              className={`${CRM_INPUT} mt-1`}
              aria-label="Modelo B do teste A/B"
            >
              <option value="">Escolha o modelo B</option>
              {template && !templates.some((t) => t.name === template.name && t.language === template.language) && (
                <option value={`${template.name}|${template.language}`}>{template.name} (não está mais aprovado)</option>
              )}
              {templates.map((t) => (
                <option key={`${t.name}|${t.language}`} value={`${t.name}|${t.language}`}>
                  {t.name} · {t.language}
                  {t.header === "image" ? " · com imagem" : t.header === "other" ? " · topo não suportado" : ""}
                </option>
              ))}
            </select>
          </label>
          {template?.body && <p className="rounded-lg bg-crm-sunken px-3 py-2 text-[12.5px] text-crm-dim whitespace-pre-wrap">{template.body}</p>}
          {meta?.header === "other" && <p className={CRM_ALERT}>O modelo B tem no topo um vídeo, documento ou texto com variável, que o CRM ainda não envia.</p>}
          {coldOutreach && meta && !meta.optOutButton && (
            <p className={CRM_ALERT}>Na prospecção fria, o modelo B também precisa de um botão de resposta rápida para sair (“Não quero receber”, “Não quero” ou “Sair”).</p>
          )}
          {meta?.header === "image" && (
            <label className="block">
              <span className={CRM_LABEL}>Imagem do topo do modelo B</span>
              <select
                value={headerImage ?? ""}
                onChange={(e) => onHeaderImage((e.target.value || null) as CampaignHeaderImage | null)}
                className={`${CRM_INPUT} mt-1`}
                aria-label="Imagem do topo do modelo B"
              >
                <option value="">Escolha a imagem</option>
                {CAMPAIGN_HEADER_IMAGES.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {paramCount > 0 && (
            <div className="space-y-2">
              <p className="text-[12px] text-crm-dim">O que vai em cada campo do modelo B:</p>
              {params.slice(0, paramCount).map((p, i) => {
                const isName = p.source === "first_name" || p.source === "name";
                return (
                  <div key={i} className="grid grid-cols-[2.5rem_minmax(0,1fr)] sm:grid-cols-[2.5rem_minmax(0,14rem)_minmax(0,1fr)] gap-2 items-center">
                    <span className="text-[12px] font-semibold text-crm-faint">{`{{${i + 1}}}`}</span>
                    <select
                      value={p.source}
                      onChange={(e) => onParam(i, { source: e.target.value as ParamSource })}
                      aria-label={`Modelo B, campo ${i + 1}: de onde vem`}
                      className={CRM_INPUT}
                    >
                      {PARAM_SOURCES.map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.label}
                        </option>
                      ))}
                    </select>
                    <input
                      value={p.text}
                      onChange={(e) => onParam(i, { text: e.target.value })}
                      maxLength={200}
                      aria-label={p.source === "text" ? `Modelo B, campo ${i + 1}: texto` : `Modelo B, campo ${i + 1}: texto se o dado faltar`}
                      placeholder={p.source === "text" ? "Texto" : isName ? "Texto se faltar (opcional)" : "Texto se o dado faltar"}
                      className={`${CRM_INPUT} col-start-2 sm:col-start-auto`}
                    />
                  </div>
                );
              })}
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block">
              <span className={CRM_LABEL}>Cada modelo vai para (% do público)</span>
              <input
                type="number"
                min={AB_PERCENT.min}
                max={AB_PERCENT.max}
                value={percent}
                onChange={(e) => onPercent(clamp(e.target.value, AB_PERCENT))}
                aria-label="Porcentagem do público para cada modelo"
                className={`${CRM_INPUT} mt-1`}
              />
            </label>
            <label className="block">
              <span className={CRM_LABEL}>Esperar depois do teste (minutos)</span>
              <input
                type="number"
                min={AB_WAIT_MINUTES.min}
                max={AB_WAIT_MINUTES.max}
                step={5}
                value={wait}
                onChange={(e) => onWait(clamp(e.target.value, AB_WAIT_MINUTES))}
                aria-label="Minutos de espera antes do vencedor"
                className={`${CRM_INPUT} mt-1`}
              />
            </label>
          </div>
          {eligible !== null && <AbSplitNote eligible={eligible} percent={percent} wait={wait} />}
        </div>
      )}
    </div>
  );
}

function Num({ label, value, note, tone }: { label: string; value: number; note?: string; tone?: string }) {
  return (
    <div className="rounded-xl border border-crm-line bg-crm-card px-3.5 py-3 shadow-[var(--crm-shadow)] min-w-0">
      <p className={`${CRM_LABEL} leading-snug`}>{label}</p>
      <p className={`crm-display text-[24px] leading-tight mt-1 tabular-nums ${tone ?? ""}`}>{value}</p>
      {note && <p className="text-[11px] text-crm-faint leading-snug">{note}</p>}
    </div>
  );
}
