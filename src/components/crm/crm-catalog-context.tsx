"use client";

// The Personalização catalog (options and tags) on the client: loaded once
// by the CRM page, refreshed after an edit in Personalização. Every list,
// label and tag chip on the screens reads from here, so a new option shows
// up everywhere at once.

import { createContext, useCallback, useContext, useMemo, useState } from "react";
import { TAG_CATEGORIES, type CrmCatalog, type CrmOption, type CrmTag, type OptionKind, type TagColor } from "@/lib/crm-catalog";
import { registerStageLabels, stagesOf } from "@/lib/crm-types";

type StageInfo = ReturnType<typeof stagesOf>[number];

type CatalogApi = {
  catalog: CrmCatalog;
  /** Active options of a list, in order. `keep` adds a record's current value even if it was archived. */
  options: (kind: OptionKind, keep?: string | null) => CrmOption[];
  /** Label of an option (archived ones included); the code itself when unknown. */
  label: (kind: OptionKind, id: string | null | undefined) => string;
  /** Color of an option of a colored list (task types, priorities); gray when unknown. */
  color: (kind: OptionKind, id: string | null | undefined) => TagColor;
  tag: (id: string) => CrmTag | undefined;
  /** The funnel's stages in order (Personalização), with probability; `keep` adds a record's archived stage. */
  stages: (keep?: string | readonly string[] | null) => StageInfo[];
  /** Dot class of a stage's color. */
  stageDot: (id: string | null | undefined) => string;
  /** Active tags grouped by category, in order. */
  tagGroups: { id: string; label: string; tags: CrmTag[] }[];
  refresh: () => Promise<void>;
  /** Whether this person edits Personalização (Administrador): can add a segment right from the field. */
  canCustomize: boolean;
};

const Ctx = createContext<CatalogApi | null>(null);

export function CrmCatalogProvider({ initial, canCustomize = false, children }: { initial: CrmCatalog; canCustomize?: boolean; children: React.ReactNode }) {
  const [catalog, setCatalog] = useState(initial);
  const refresh = useCallback(async () => {
    const res = await fetch("/api/crm/catalog/");
    const data = (await res.json().catch(() => null)) as { catalog?: CrmCatalog } | null;
    if (res.ok && data?.catalog) setCatalog(data.catalog);
  }, []);
  const api = useMemo<CatalogApi>(() => {
    const byKey = new Map(catalog.options.map((o) => [`${o.kind}:${o.id}`, o]));
    // stageLabel() anywhere on the screens follows the names as renamed.
    registerStageLabels(catalog.options.filter((o) => o.kind === "stage"));
    const tagById = new Map(catalog.tags.map((t) => [t.id, t]));
    return {
      catalog,
      options: (kind, keep) =>
        catalog.options.filter((o) => o.kind === kind && (!o.archived || (keep != null && o.id === keep))).sort((a, b) => a.sort - b.sort),
      label: (kind, id) => (id ? byKey.get(`${kind}:${id}`)?.label ?? id : ""),
      color: (kind, id) => (id ? byKey.get(`${kind}:${id}`)?.color ?? "cinza" : "cinza"),
      tag: (id) => tagById.get(id),
      stages: (keep) => stagesOf(catalog, keep),
      stageDot: (id) => TAG_DOT[(id ? byKey.get(`stage:${id}`)?.color : null) ?? "cinza"],
      tagGroups: TAG_CATEGORIES.map((c) => ({
        id: c.id,
        label: c.label,
        tags: catalog.tags.filter((t) => t.category === c.id && !t.archived).sort((a, b) => a.sort - b.sort),
      })),
      refresh,
      canCustomize,
    };
  }, [catalog, refresh, canCustomize]);
  return <Ctx.Provider value={api}>{children}</Ctx.Provider>;
}

export function useCatalog(): CatalogApi {
  const api = useContext(Ctx);
  if (!api) throw new Error("useCatalog outside CrmCatalogProvider");
  return api;
}

/** Chip classes per tag color — literal strings so Tailwind keeps them. Text stays readable in both themes. */
export const TAG_TONE: Record<TagColor, string> = {
  azul: "bg-crm-accent/10 text-crm-accent border-crm-accent/25",
  verde: "bg-crm-green/10 text-crm-green border-crm-green/25",
  amarelo: "bg-crm-amber/10 text-crm-amber border-crm-amber/30",
  vermelho: "bg-crm-red/10 text-crm-red border-crm-red/25",
  roxo: "bg-crm-violet/10 text-crm-violet border-crm-violet/25",
  turquesa: "bg-crm-chart-2/10 text-crm-chart-2 border-crm-chart-2/30",
  cinza: "bg-crm-sunken text-crm-dim border-crm-line",
};

/** Solid swatch per color (a dot next to an option, the color picker). */
export const TAG_DOT: Record<TagColor, string> = {
  azul: "bg-crm-accent",
  verde: "bg-crm-green",
  amarelo: "bg-crm-amber",
  vermelho: "bg-crm-red",
  roxo: "bg-crm-violet",
  turquesa: "bg-crm-chart-2",
  cinza: "bg-crm-line-strong",
};

/** The colored dot of a funnel stage (its color in Personalização). */
export function StageDot({ stage, className = "h-2 w-2" }: { stage: string | null | undefined; className?: string }) {
  const { stageDot } = useCatalog();
  return <span className={`${className} rounded-full ${stageDot(stage)}`} aria-hidden="true" />;
}

export function TagChip({ tag, onRemove, title, small }: { tag: CrmTag; onRemove?: () => void; title?: string; small?: boolean }) {
  return (
    <span
      title={title ?? tag.description ?? undefined}
      className={`inline-flex items-center gap-1 rounded-full border font-medium whitespace-nowrap max-w-full ${small ? "px-1.5 py-px text-[10.5px]" : "px-2 py-0.5 text-[11.5px]"} ${TAG_TONE[tag.color]}`}
    >
      <span className="truncate">{tag.label}</span>
      {tag.archived && <span className="opacity-70">(arquivada)</span>}
      {onRemove && (
        <button type="button" onClick={onRemove} aria-label={`Remover etiqueta ${tag.label}`} className="-mr-0.5 leading-none opacity-70 hover:opacity-100">
          ×
        </button>
      )}
    </span>
  );
}

/** Up to `max` chips, then "+N". */
export function TagChips({ ids, max = 3, small = true }: { ids: string[]; max?: number; small?: boolean }) {
  const { tag } = useCatalog();
  const tags = ids.map(tag).filter((t): t is CrmTag => Boolean(t));
  if (tags.length === 0) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-1 min-w-0">
      {tags.slice(0, max).map((t) => (
        <TagChip key={t.id} tag={t} small={small} />
      ))}
      {tags.length > max && <span className="text-[10.5px] text-crm-faint">+{tags.length - max}</span>}
    </span>
  );
}

const NEW_SEGMENT = "__novo_segmento__";

/**
 * Select for a segment (stored as text): the list's active segments plus the
 * record's current value. The Administrador can add a new segment right here
 * ("+ Novo segmento…"), which goes to the Personalização list for everyone.
 */
export function SegmentSelect({
  value,
  onChange,
  className,
  label = "Segmento",
  emptyLabel = "Sem segmento",
}: {
  value: string;
  onChange: (v: string) => void;
  className?: string;
  label?: string;
  emptyLabel?: string;
}) {
  const { options, refresh, canCustomize } = useCatalog();
  const list = options("segment").map((o) => o.label);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create() {
    const name = draft.trim();
    if (!name || saving) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/crm/catalog/options/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "segment", label: name }),
      });
      const data = (await res.json().catch(() => null)) as { option?: CrmOption; error?: string } | null;
      if (!res.ok || !data?.option) {
        setError(data?.error ?? "Não foi possível criar o segmento.");
        return;
      }
      await refresh();
      onChange(data.option.label);
      setAdding(false);
      setDraft("");
    } catch {
      setError("Não foi possível criar o segmento.");
    } finally {
      setSaving(false);
    }
  }

  if (adding) {
    return (
      <div className="space-y-1">
        <div className="flex items-center gap-1.5">
          <input
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              // Enter adds the segment (and never submits the form around it); Esc gives up.
              if (e.key === "Enter") {
                e.preventDefault();
                void create();
              } else if (e.key === "Escape") {
                e.preventDefault();
                setAdding(false);
              }
            }}
            maxLength={60}
            placeholder="Nome do novo segmento"
            aria-label="Nome do novo segmento"
            className={`${className ?? ""} min-w-0 flex-1`}
          />
          <button
            type="button"
            onClick={() => void create()}
            disabled={saving || !draft.trim()}
            className="shrink-0 rounded-full bg-crm-accent px-3 py-1.5 text-[12px] font-semibold text-crm-on-accent disabled:opacity-50"
          >
            {saving ? "Criando..." : "Criar"}
          </button>
          <button
            type="button"
            onClick={() => {
              setAdding(false);
              setError(null);
            }}
            aria-label="Cancelar novo segmento"
            className="shrink-0 px-1 text-[18px] leading-none text-crm-dim hover:text-crm-text"
          >
            ×
          </button>
        </div>
        {error && (
          <p className="text-[11.5px] text-crm-red" role="alert">
            {error}
          </p>
        )}
      </div>
    );
  }

  return (
    <select
      value={value}
      onChange={(e) => {
        if (e.target.value === NEW_SEGMENT) {
          setDraft("");
          setError(null);
          setAdding(true);
          return;
        }
        onChange(e.target.value);
      }}
      aria-label={label}
      className={className}
    >
      <option value="">{emptyLabel}</option>
      {value && !list.includes(value) && <option value={value}>{value}</option>}
      {list.map((s) => (
        <option key={s} value={s}>
          {s}
        </option>
      ))}
      {canCustomize ? (
        <option value={NEW_SEGMENT}>+ Novo segmento…</option>
      ) : (
        list.length === 0 && (
          <option value="" disabled>
            Nenhum segmento cadastrado: o Administrador cadastra em Personalização
          </option>
        )
      )}
    </select>
  );
}
