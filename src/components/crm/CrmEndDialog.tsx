"use client";

// "Encerrar atendimento" (asked by Vitor, dez/2026): how the conversation
// ended — venda fechada, venda perdida (houve contato), sem contato (não
// respondeu) or retomar depois. With an open opportunity, the choice opens
// that opportunity's own tabulação (Venda fechada or Encerrar sem venda);
// without one, the reason and an observation are asked here and go on the
// contact. Either way the contact leaves the lists until it writes again.

import { useEffect, useState, type FormEvent } from "react";
import { CLOSE_GROUPS, reasonGroup, type CloseGroup } from "@/lib/crm-catalog";
import { CRM_BTN_PRIMARY, CRM_INPUT, CRM_LABEL } from "./crm-styles";
import { useCatalog } from "./crm-catalog-context";

const HINT: Record<CloseGroup, string> = {
  positivo: "Fechou negócio.",
  negativo: "Houve contato (conversou, mandou proposta) e não fechou.",
  sem_conversao: "Não houve conversa: não respondeu, número inválido…",
  futuro: "Não é agora: retomar numa data.",
};

export default function CrmEndDialog({
  contactName,
  hasOpenDeal,
  onPick,
  onEnd,
  onCancel,
}: {
  contactName: string;
  /** With an open opportunity, the choice goes on to its tabulação. */
  hasOpenDeal: boolean;
  onPick: (group: CloseGroup) => void;
  onEnd: (fields: { group: CloseGroup; reason: string; note: string }) => Promise<void>;
  onCancel: () => void;
}) {
  const { options } = useCatalog();
  const [group, setGroup] = useState<CloseGroup | "">("");
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const reasons = !group ? [] : group === "positivo" ? options("won_reason") : options("lost_reason").filter((o) => reasonGroup(o) === group);

  useEffect(() => {
    function onKey(e: globalThis.KeyboardEvent) {
      if (e.key === "Escape") onCancel();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onCancel]);

  const missing = hasOpenDeal
    ? [!group && "como terminou"]
    : [!group && "como terminou", group && group !== "positivo" && !reason && "o motivo", !note.trim() && "a observação"];
  const first = missing.find((m): m is string => Boolean(m));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (first || !group) return;
    if (hasOpenDeal) return onPick(group);
    setBusy(true);
    try {
      await onEnd({ group, reason, note });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[55] flex items-center justify-center bg-black/50 px-4" onClick={onCancel}>
      <form
        onSubmit={submit}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="crm-end-title"
        className="w-full max-w-md max-h-[calc(100vh-32px)] overflow-y-auto rounded-2xl border border-crm-line bg-crm-raised text-crm-text p-5 shadow-[var(--crm-shadow-lg)] space-y-4"
      >
        <div className="min-w-0">
          <h2 id="crm-end-title" className="crm-display text-[17px]">
            Encerrar atendimento
          </h2>
          <p className="text-[12px] text-crm-dim truncate">{contactName}</p>
        </div>

        <fieldset className="space-y-1.5">
          <legend className={CRM_LABEL}>Como terminou?</legend>
          {CLOSE_GROUPS.map((g) => (
            <label
              key={g.id}
              className={`flex items-start gap-2.5 rounded-lg border px-3 py-2 cursor-pointer transition-colors ${
                group === g.id ? "border-crm-accent bg-crm-accent/[0.06]" : "border-crm-line hover:border-crm-line-strong"
              }`}
            >
              <input
                type="radio"
                name="end-group"
                value={g.id}
                checked={group === g.id}
                onChange={() => {
                  setGroup(g.id);
                  setReason("");
                }}
                className="mt-1 accent-[var(--crm-accent)]"
              />
              <span className="min-w-0">
                <span className="block text-[13px] font-medium">{g.label}</span>
                <span className="block text-[11.5px] text-crm-dim">{HINT[g.id]}</span>
              </span>
            </label>
          ))}
        </fieldset>

        {!hasOpenDeal && group && (
          <>
            <label className="block">
              <span className={CRM_LABEL}>Motivo{group === "positivo" ? " (opcional)" : ""}</span>
              <select value={reason} onChange={(e) => setReason(e.target.value)} aria-label="Motivo do encerramento" className={`${CRM_INPUT} mt-1`}>
                <option value="">Escolha o motivo</option>
                {reasons.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className={CRM_LABEL}>Observações</span>
              <textarea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                rows={2}
                placeholder="O que aconteceu, em poucas palavras"
                aria-label="Observações do encerramento"
                className={`${CRM_INPUT} mt-1 resize-y`}
              />
            </label>
          </>
        )}

        <p className="text-[11.5px] text-crm-dim">
          {hasOpenDeal
            ? "A oportunidade aberta é encerrada com a tabulação do próximo passo."
            : "Sem oportunidade aberta: a tabulação fica no contato."}{" "}
          O contato sai de Contatos, do funil e de Conversas (vai para Encerrados) até escrever de novo.
        </p>

        <div className="flex items-center justify-end gap-2">
          {first && <span className="mr-auto text-[11.5px] text-crm-faint">Falta {first}</span>}
          <button type="button" onClick={onCancel} className="text-[12.5px] px-3 text-crm-dim hover:text-crm-text">
            Cancelar
          </button>
          <button type="submit" disabled={Boolean(first) || busy} className={CRM_BTN_PRIMARY}>
            {hasOpenDeal ? "Continuar" : "Encerrar atendimento"}
          </button>
        </div>
      </form>
    </div>
  );
}
