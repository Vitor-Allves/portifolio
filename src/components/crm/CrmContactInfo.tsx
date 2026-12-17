"use client";

import type { FormEvent } from "react";
import { CRM_CONSENT, CRM_POTENTIALS, formatPhone, type CrmContactDetail } from "@/lib/crm-types";
import { CRM_BTN_OUTLINE, CRM_INPUT, CRM_LABEL, CRM_LINK_BTN } from "./crm-styles";
import { dateTime, shortDate } from "./crm-format";
import CrmCompanyField from "./CrmCompanyField";
import { ServiceSelect, TemperatureSelect } from "./crm-fields";
import { SegmentSelect, useCatalog } from "./crm-catalog-context";
import { describeEvent } from "./crm-event-text";

// The contact's own record — data, consent, ad, notes and history — shared by
// the "Detalhes e histórico" tab (funnel, Contatos) and the side panel of
// Conversas. Saving goes through the panel's `patch` (PATCH the contact), so
// errors land where that panel shows them.

type Patch = (body: Record<string, unknown>) => Promise<boolean>;

/** Unsaved edits of Dados do contato (kept by the panel across tabs and the side panel closing). */
export type ContactDraft = {
  name: string;
  phone: string;
  email: string;
  jobTitle: string;
  company: string;
  segment: string;
  city: string;
  source: string;
  referredBy: string;
  consentSource: string;
  temperature: string;
  serviceInterest: string;
  returnAt: string;
  isDecisionMaker: boolean;
  altPhone: string;
  potential: string;
  need: string;
};

function formFrom(detail: CrmContactDetail): ContactDraft {
  return {
    name: detail.name,
    phone: detail.phone ? formatPhone(detail.phone) : "",
    email: detail.email ?? "",
    jobTitle: detail.jobTitle ?? "",
    company: detail.company ?? "",
    segment: detail.segment ?? "",
    city: detail.city ?? "",
    source: detail.source,
    referredBy: detail.referredBy ?? "",
    consentSource: detail.consentSource ?? "",
    temperature: detail.temperature ?? "",
    serviceInterest: detail.serviceInterest ?? "",
    returnAt: detail.returnAt ?? "",
    isDecisionMaker: detail.isDecisionMaker,
    altPhone: detail.altPhone ?? "",
    potential: detail.potential ?? "",
    need: detail.need ?? "",
  };
}

/**
 * Dados do contato + Consentimento e situação. Without "editar contatos" (or
 * on someone else's lead, for a Comercial) the data is shown, not editable.
 * `compact`: one column (the side panel of Conversas).
 */
export function ContactRecord({
  detail,
  canEdit,
  canArchive,
  patch,
  onArchived,
  draft: form,
  onDraft: setForm,
  compact = false,
}: {
  detail: CrmContactDetail;
  canEdit: boolean;
  canArchive: boolean;
  patch: Patch;
  onArchived: () => void;
  draft: ContactDraft | null;
  onDraft: (draft: ContactDraft | null) => void;
  compact?: boolean;
}) {
  const { options } = useCatalog();
  const fields = form ?? formFrom(detail);
  const edit = (changes: Partial<ContactDraft>) => setForm({ ...fields, ...changes });
  const grid = compact ? "grid grid-cols-1 gap-2" : "grid grid-cols-1 sm:grid-cols-2 gap-2";

  return (
    <>
      <fieldset disabled={!canEdit} aria-label="Dados do contato" className="space-y-2 min-w-0 border-0 p-0 m-0 disabled:[&_input]:opacity-75 disabled:[&_select]:opacity-75">
        <h3 className={CRM_LABEL}>Dados do contato</h3>
        <input value={fields.name} onChange={(e) => edit({ name: e.target.value })} aria-label="Nome" placeholder="Nome" className={CRM_INPUT} />
        <div className={grid}>
          <input value={fields.phone} onChange={(e) => edit({ phone: e.target.value })} inputMode="tel" aria-label="WhatsApp" placeholder="WhatsApp" className={CRM_INPUT} />
          <input value={fields.email} onChange={(e) => edit({ email: e.target.value })} type="email" aria-label="E-mail" placeholder="E-mail" className={CRM_INPUT} />
          <CrmCompanyField value={fields.company} onChange={(v) => edit({ company: v })} ariaLabel="Empresa" placeholder="Empresa" />
          <input value={fields.jobTitle} onChange={(e) => edit({ jobTitle: e.target.value })} aria-label="Cargo" placeholder="Cargo" className={CRM_INPUT} />
          <SegmentSelect value={fields.segment} onChange={(v) => edit({ segment: v })} className={CRM_INPUT} emptyLabel={detail.companyId ? "Segmento (da empresa)" : "Sem segmento"} />
          <input value={fields.city} onChange={(e) => edit({ city: e.target.value })} aria-label="Cidade" placeholder={detail.companyId ? "Cidade (da empresa)" : "Cidade"} className={CRM_INPUT} />
          <select value={fields.source} onChange={(e) => edit({ source: e.target.value })} aria-label="Origem" className={CRM_INPUT}>
            {options("source", detail.source).map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
          <input value={fields.referredBy} onChange={(e) => edit({ referredBy: e.target.value })} aria-label="Indicado por" placeholder="Indicado por (ex.: Carlos, BNI)" className={CRM_INPUT} />
          <TemperatureSelect value={fields.temperature} onChange={(v) => edit({ temperature: v })} className={CRM_INPUT} />
          <ServiceSelect value={fields.serviceInterest} onChange={(v) => edit({ serviceInterest: v })} label="Serviço de interesse" emptyLabel="Serviço de interesse" className={CRM_INPUT} />
          <label className="block">
            <span className={CRM_LABEL}>Retorno previsto</span>
            <input type="date" value={fields.returnAt} onChange={(e) => edit({ returnAt: e.target.value })} aria-label="Retorno previsto" className={`${CRM_INPUT} mt-1`} />
          </label>
          <label className={`flex items-center gap-2 text-[13px] text-crm-text ${compact ? "py-1" : "self-end pb-2"}`}>
            <input type="checkbox" checked={fields.isDecisionMaker} onChange={(e) => edit({ isDecisionMaker: e.target.checked })} className="h-4 w-4 accent-[var(--crm-accent)]" />
            Decisor na empresa
          </label>
          <input value={fields.altPhone} onChange={(e) => edit({ altPhone: e.target.value })} inputMode="tel" aria-label="Outro telefone" placeholder="Outro telefone (fixo, recado)" className={CRM_INPUT} />
          <select value={fields.potential} onChange={(e) => edit({ potential: e.target.value })} aria-label="Potencial comercial" className={CRM_INPUT}>
            <option value="">Potencial comercial</option>
            {CRM_POTENTIALS.map((p) => (
              <option key={p.id} value={p.id}>
                Potencial {p.label.toLowerCase()}
              </option>
            ))}
          </select>
        </div>
        <textarea
          value={fields.need}
          onChange={(e) => edit({ need: e.target.value })}
          rows={2}
          aria-label="Necessidade identificada"
          placeholder="Necessidade identificada (o que o lead precisa resolver)"
          className={`${CRM_INPUT} resize-y`}
        />
        {detail.companyId && <p className="text-[11.5px] text-crm-faint">Segmento e cidade ficam na empresa e valem para todos os contatos dela.</p>}
        <button
          type="button"
          disabled={!form}
          onClick={async () => {
            if (form && (await patch(form))) setForm(null);
          }}
          className={CRM_LINK_BTN}
        >
          Salvar dados
        </button>
      </fieldset>

      <fieldset disabled={!canEdit} aria-label="Consentimento e situação" className="space-y-2 min-w-0 border-0 p-0 m-0">
        <h3 className={CRM_LABEL}>Consentimento e situação</h3>
        <div className={grid}>
          <select value={detail.consentStatus} onChange={(e) => void patch({ consentStatus: e.target.value })} aria-label="Consentimento" className={CRM_INPUT}>
            {CRM_CONSENT.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
          <input
            value={fields.consentSource}
            onChange={(e) => edit({ consentSource: e.target.value })}
            aria-label="Como aceitou ser contatado"
            placeholder="Como aceitou (ex.: formulário do site)"
            className={CRM_INPUT}
          />
        </div>
        {detail.consentAt && detail.consentStatus === "sim" && <p className="text-[11.5px] text-crm-faint">Registrado em {shortDate(detail.consentAt)}.</p>}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {detail.optedOutAt ? (
            <>
              <span className="text-[12px] text-crm-red">Descadastrado em {shortDate(detail.optedOutAt)}: não recebe campanhas.</span>
              <button type="button" onClick={() => void patch({ optedOut: false })} className={CRM_BTN_OUTLINE}>
                Remover descadastro
              </button>
            </>
          ) : (
            <button type="button" onClick={() => void patch({ optedOut: true })} className={CRM_BTN_OUTLINE}>
              Marcar descadastro
            </button>
          )}
          {!canArchive ? null : detail.archivedAt ? (
            <button type="button" onClick={() => void patch({ archived: false })} className={CRM_BTN_OUTLINE}>
              Restaurar contato
            </button>
          ) : (
            <button
              type="button"
              onClick={async () => {
                if (window.confirm(`Arquivar ${detail.name}? Ele sai do funil, mas nada é apagado e dá para restaurar em Contatos → Arquivados.`)) {
                  if (await patch({ archived: true })) onArchived();
                }
              }}
              className={`${CRM_BTN_OUTLINE} hover:!text-crm-red hover:!border-crm-red/40`}
            >
              Arquivar contato
            </button>
          )}
        </div>
      </fieldset>
    </>
  );
}

/** The ad the contact came from (Click-to-WhatsApp), when there is one. */
export function ContactAdReferral({ referral }: { referral: CrmContactDetail["adReferral"] }) {
  if (!referral) return null;
  return (
    <section className="space-y-1" aria-label="Veio de um anúncio">
      <h3 className={CRM_LABEL}>Veio de um anúncio</h3>
      {referral.headline && <p className="text-[13px] text-crm-text">{referral.headline}</p>}
      <p className="text-[12px] text-crm-dim">
        {referral.sourceId ? `ID do anúncio: ${referral.sourceId}` : "ID do anúncio não informado"}
        {referral.sourceUrl && /^https?:\/\//i.test(referral.sourceUrl) && (
          <>
            {" · "}
            <a href={referral.sourceUrl} target="_blank" rel="noreferrer" className="text-crm-accent underline">
              ver anúncio
            </a>
          </>
        )}
      </p>
    </section>
  );
}

/** Internal notes (only the team sees them) and the contact's history, newest first. */
export function ContactNotes({
  detail,
  note,
  onNote: setNote,
  onError,
  onSaved,
}: {
  detail: CrmContactDetail;
  /** The note being written (kept by the panel across tabs). */
  note: string;
  onNote: (note: string) => void;
  onError: (message: string | null) => void;
  onSaved: () => Promise<void> | void;
}) {
  const { label } = useCatalog();

  async function addNote(e: FormEvent) {
    e.preventDefault();
    const res = await fetch(`/api/crm/contacts/${detail.id}/notes/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: note }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      return onError(body?.error ?? "Não foi possível salvar a nota.");
    }
    setNote("");
    onError(null);
    await onSaved();
  }

  return (
    <section className="space-y-2" aria-label="Notas e histórico">
      <h3 className={CRM_LABEL}>Notas e histórico</h3>
      <form onSubmit={addNote} className="space-y-2">
        <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder="Nota interna (só a equipe vê)" aria-label="Nova nota" className={CRM_INPUT} />
        <button type="submit" disabled={!note.trim()} className={CRM_LINK_BTN}>
          Adicionar nota
        </button>
      </form>
      <ol className="space-y-2.5 pt-1">
        {[...detail.events].reverse().map((e) => (
          <li key={e.id} className={e.kind === "note" ? "rounded-lg border border-crm-amber/30 bg-crm-amber/[0.08] px-3 py-2" : "px-1"}>
            <p className={`text-[12.5px] whitespace-pre-wrap break-words ${e.kind === "note" ? "text-crm-text" : "text-crm-dim"}`}>{describeEvent(e, label)}</p>
            <p className="text-[10.5px] text-crm-dim mt-0.5">
              {e.userName ?? "Sistema"} · {dateTime(e.createdAt)}
            </p>
          </li>
        ))}
      </ol>
    </section>
  );
}
