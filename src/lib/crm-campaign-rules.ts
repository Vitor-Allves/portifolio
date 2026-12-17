// Pure rules for Campanhas (Fase 5), shared by the server and the screens:
// statuses, how a template's {{n}} gets its value for each contact, and the
// words that unsubscribe a lead when they answer on WhatsApp.

/** How long after a campaign message an answer still counts as a reply to it (Campanhas, automação 10). */
export const CAMPAIGN_REPLY_WINDOW = "3 days";

export const CAMPAIGN_STATUS = [
  { id: "rascunho", label: "Rascunho" },
  { id: "enviando", label: "Enviando" },
  { id: "pausada", label: "Pausada" },
  { id: "concluida", label: "Concluída" },
  { id: "cancelada", label: "Cancelada" },
] as const;

export type CampaignStatus = (typeof CAMPAIGN_STATUS)[number]["id"];

export function campaignStatusLabel(status: string): string {
  return CAMPAIGN_STATUS.find((s) => s.id === status)?.label ?? status;
}

/** Where a template variable comes from. A contact field can be empty, so it always carries a fallback text. */
export const PARAM_SOURCES = [
  { id: "first_name", label: "Primeiro nome do contato" },
  { id: "name", label: "Nome completo do contato" },
  { id: "company", label: "Empresa do contato" },
  { id: "company_short", label: "Nome curto da empresa" },
  { id: "city", label: "Cidade do contato" },
  { id: "owner", label: "Nome do responsável" },
  { id: "text", label: "Texto fixo" },
] as const;

/**
 * A Google Maps business name is often a whole ad ("City Car - Estética
 * Automotiva - Martelinho de Ouro - PPF…"): keep the part before the first
 * separator and cut at a word boundary, never ending on a connector — a
 * name, not a list. Used by "Nome curto da empresa" and the "Estudo
 * exclusivo" image, so both say the same.
 */
export function shortCompanyName(raw: string, max = 32): string {
  const full = raw.replace(/\s+/g, " ").trim();
  const first = full.split(/\s+[-–—|·•]\s+|\s*\|\s*|\s*\(/)[0]?.trim() ?? "";
  let name = first.length >= 3 ? first : full;
  if (name.length > max) {
    const cut = name.slice(0, max + 1);
    const space = cut.lastIndexOf(" ");
    name = space > max * 0.5 ? cut.slice(0, space) : cut.slice(0, max);
    name = name.replace(/(\s+(e|de|da|do|das|dos|em|para|&))+$/i, "");
  }
  return name.replace(/[\s,.;:–—-]+$/, "");
}

export type ParamSource = (typeof PARAM_SOURCES)[number]["id"];

export type CampaignParam = { source: ParamSource; text: string };

export function isParamSource(v: unknown): v is ParamSource {
  return PARAM_SOURCES.some((p) => p.id === v);
}

export type ParamContact = { name: string; company: string | null; ownerName: string | null; city?: string | null };

/** The value of each {{n}} for one contact. Empty field → the fallback text. */
export function resolveParams(params: CampaignParam[], c: ParamContact): string[] {
  return params.map((p) => {
    const first = c.name.trim().split(/\s+/)[0] ?? "";
    const value =
      p.source === "first_name"
        ? first
        : p.source === "name"
          ? c.name.trim()
          : p.source === "company"
            ? c.company?.trim()
            : p.source === "company_short"
              ? c.company?.trim()
                ? shortCompanyName(c.company)
                : ""
              : p.source === "city"
                ? c.city?.trim()
                : p.source === "owner"
                  ? c.ownerName?.trim()
                  : "";
    return (value || p.text).trim();
  });
}

/** What a template body reads like for one contact: {{1}} → its value (a field still empty stays as {{n}}). */
export function fillTemplate(body: string, values: string[]): string {
  return body.replace(/\{\{(\d+)\}\}/g, (all, n) => values[Number(n) - 1] || all);
}

/** Why a contact in the filtered audience won't receive the campaign. */
export const SKIP_REASONS = {
  sem_consentimento: "Não deu consentimento",
  descadastrado: "Pediu para não receber",
  sem_telefone: "Sem WhatsApp cadastrado",
  arquivado: "Arquivado",
  cancelada: "Campanha cancelada antes do envio",
  sem_imagem: "Sem imagem enviada",
} as const;

/** Meta keeps an uploaded image 30 days; the CRM stops using it a day before. */
export const CONTACT_IMAGE_DAYS = 29;

function imageKeyFold(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

/** Accents and symbols out, case kept: tells "EKO ESQUADRIAS" from "Eko Esquadrias" (two companies). */
function imageCaseFold(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9]+/g, "");
}

/**
 * The file name without folder and extension, and the copy number Windows
 * adds when two files would get the same name ("Nome (2).png" → 2; else 1).
 */
function imageFileBase(fileName: string): { base: string; copy: number } {
  const base = fileName.replace(/^.*[\\/]/, "").replace(/\.[a-z0-9]{2,5}$/i, "");
  const m = base.match(/\s*\((\d{1,3})\)\s*$/);
  return m ? { base: base.slice(0, m.index), copy: Number(m[1]) } : { base, copy: 1 };
}

const LEADING_NUMBER = /^\s*\d+\s*[-–—_.)]?\s*/;

/** "0001 - CYMAZ Energia Solar Fotovoltaica.png" → "cymazenergiasolarfotovoltaica" (number, extension, copy number, accents, case and symbols out). */
export function imageFileKey(fileName: string): string {
  return imageKeyFold(imageFileBase(fileName).base.replace(LEADING_NUMBER, ""));
}

/**
 * The keys a file may go by, most literal first: the whole name ("360
 * Estética Automotiva", "2i Esquadrias" — the number is part of the
 * company), then without a leading "0001 - " numbering.
 */
function imageFileKeys(fileName: string, fold: (s: string) => string): string[] {
  const { base } = imageFileBase(fileName);
  return [...new Set([fold(base), fold(base.replace(LEADING_NUMBER, ""))].filter(Boolean))];
}

/** The order the files were numbered in ("0001 - …" → 1), to hand out images of repeated names in order. */
export function imageFileNumber(fileName: string): number {
  const m = fileName.replace(/^.*[\\/]/, "").match(/^\s*(\d+)\s*[-–—_.)]\s*/);
  return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
}

export function contactImageKey(name: string): string {
  return imageKeyFold(name);
}

export function contactImageCaseKey(name: string): string {
  return imageCaseFold(name);
}

export type ImageMatch = { file: string; contactId: string };

/** A contact name the CRM cut at 120 characters still finds its longer file name — when it says this much. */
const CUT_NAME_MIN_KEY = 60;

/**
 * Which contact each image file belongs to, by the company name in the file
 * name: the same name (ignoring accents, case and symbols); when the file
 * name was cut short, the only contact whose name starts with it; when the
 * contact's name was cut short (the CRM keeps 120 characters), the contact
 * whose long name the file starts with. A name that differs only in case
 * ("EKO ESQUADRIAS" / "Eko Esquadrias") goes to the contact written the same
 * way. Contacts sharing a name get that name's files in order — number,
 * then Windows' copy number ("Nome.png", "Nome (2).png"…) — following the
 * order the contacts are listed in (the spreadsheet's). A contact gets one
 * file at most.
 */
export function matchImageFiles(
  files: string[],
  contacts: { id: string; keys: string[]; caseKeys?: string[] }[]
): { matches: ImageMatch[]; unmatched: string[] } {
  const byKey = new Map<string, string[]>();
  const caseKeysOf = new Map<string, Set<string>>();
  for (const c of contacts) {
    for (const k of new Set(c.keys.filter((k) => k.length > 0))) byKey.set(k, [...(byKey.get(k) ?? []), c.id]);
    caseKeysOf.set(c.id, new Set((c.caseKeys ?? []).filter(Boolean)));
  }
  const allKeys = [...byKey.keys()];
  const taken = new Set<string>();
  const matches: ImageMatch[] = [];
  const unmatched: string[] = [];
  const ordered = [...files].sort(
    (a, b) =>
      imageFileNumber(a) - imageFileNumber(b) ||
      imageFileKey(a).localeCompare(imageFileKey(b)) ||
      imageFileBase(a).copy - imageFileBase(b).copy ||
      a.localeCompare(b)
  );
  for (const file of ordered) {
    const keys = imageFileKeys(file, imageKeyFold);
    let ids: string[] | undefined;
    for (const k of keys) if (!ids) ids = byKey.get(k);
    // The file name cut short: the only contact whose name starts with it.
    for (const k of keys) {
      if (ids || k.length < 12) continue;
      const starts = allKeys.filter((x) => x.startsWith(k));
      if (starts.length === 1) ids = byKey.get(starts[0]);
    }
    // The contact's name cut short: the longest one the file name starts with.
    if (!ids) {
      const cut = allKeys.filter((x) => x.length >= CUT_NAME_MIN_KEY && keys.some((k) => k.startsWith(x))).sort((a, b) => b.length - a.length);
      if (cut.length > 0 && (cut.length === 1 || cut[0].length > cut[1].length)) ids = byKey.get(cut[0]);
    }
    const free = (ids ?? []).filter((x) => !taken.has(x));
    const caseKeys = imageFileKeys(file, imageCaseFold);
    // "Nome (3).png" is the third contact of that name in the spreadsheet,
    // even when only some of the files are sent again.
    const { copy } = imageFileBase(file);
    const byCopy = copy > 1 ? ids?.[copy - 1] : undefined;
    const id =
      (byCopy && !taken.has(byCopy) ? byCopy : undefined) ??
      free.find((x) => caseKeys.some((k) => caseKeysOf.get(x)?.has(k))) ??
      free[0];
    if (!id) {
      unmatched.push(file);
      continue;
    }
    taken.add(id);
    matches.push({ file, contactId: id });
  }
  return { matches, unmatched };
}

export type SkipReason = keyof typeof SKIP_REASONS;

// Whole-message answers only: "quero sair mais cedo" must not unsubscribe anyone.
const OPT_OUT_WORDS = new Set([
  "sair",
  "parar",
  "pare",
  "stop",
  "cancelar",
  "descadastrar",
  "descadastro",
  "remover",
  "nao quero receber",
  "nao quero mais receber",
  "nao quero mais",
  "nao enviar",
  "nao envie mais",
  "parar de receber",
  "parar promocoes",
  "sair da lista",
]);

/**
 * A template's quick-reply buttons say more with less: next to "Quero
 * receber", a button "Não quero" is the way out (asked by Vitor, dez/2026).
 * Only as a tapped button — typed in a conversation, "não quero" is just an
 * answer, never an unsubscribe.
 */
const OPT_OUT_BUTTONS = new Set(["nao quero", "nao tenho interesse"]);

function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** True when the whole message is a request to stop receiving messages ("SAIR", "Parar.", "não quero receber"). */
export function isOptOutText(body: string | null | undefined): boolean {
  if (!body || body.length > 60) return false;
  return OPT_OUT_WORDS.has(normalize(body));
}

/** True when a template's quick-reply button (its text, as tapped) unsubscribes: the typed opt-outs plus "Não quero". */
export function isOptOutButtonText(text: string | null | undefined): boolean {
  if (!text || text.length > 60) return false;
  return isOptOutText(text) || OPT_OUT_BUTTONS.has(normalize(text));
}

export const OPT_OUT_CONFIRMATION =
  "Pronto, você não vai mais receber nossas mensagens de campanha. Se quiser falar com a gente, é só mandar uma mensagem por aqui.";

/** Who the campaign goes to: the same filters as Contatos (archived contacts never). */
export type CampaignAudience = {
  stage?: string;
  owner?: string;
  source?: string;
  segment?: string;
  city?: string;
  companyId?: string;
  /** Only contacts with this tag. */
  tag?: string;
  /** Contacts that entered the CRM from / until this day (YYYY-MM-DD, Brasília), inclusive. */
  createdFrom?: string;
  createdTo?: string;
  /** Contacts taken out of this campaign by hand (Fase 4). */
  exclude?: string[];
};

export const AUDIENCE_KEYS = ["stage", "owner", "source", "segment", "city", "companyId", "tag"] as const;

/** Most contacts that can be taken out of one campaign by hand. */
export const MAX_EXCLUDED = 5000;

/** A real calendar day, YYYY-MM-DD (so 2026-02-31 is refused before it reaches the database). */
const isDay = (v: unknown): v is string => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};

export function cleanAudience(raw: unknown): CampaignAudience {
  const out: CampaignAudience = {};
  if (!raw || typeof raw !== "object") return out;
  const r = raw as Record<string, unknown>;
  for (const k of AUDIENCE_KEYS) {
    const v = r[k];
    if (typeof v === "string" && v.trim() && v !== "all") out[k] = v.trim().slice(0, 200);
  }
  if (isDay(r.createdFrom)) out.createdFrom = r.createdFrom;
  if (isDay(r.createdTo)) out.createdTo = r.createdTo;
  if (Array.isArray(r.exclude)) {
    const ids = [...new Set(r.exclude.filter((x): x is string => typeof x === "string" && x.length > 0 && x.length <= 100))].slice(0, MAX_EXCLUDED);
    if (ids.length > 0) out.exclude = ids;
  }
  return out;
}

/** A saved, reusable audience: the filters only (exclusions belong to each campaign). */
export type SavedAudience = { id: string; name: string; audience: CampaignAudience; createdByName: string | null; createdAt: string };

/** One person the filters would send to, for the "Quem vai receber" list. */
export type AudienceMember = { id: string; name: string; company: string | null; ownerName: string | null; excluded: boolean };

export type CampaignCounts = {
  /** Everyone the filters matched when sending started. */
  audience: number;
  /** Left out (no consent, unsubscribed, no phone…). */
  skipped: number;
  pending: number;
  sent: number;
  failed: number;
  delivered: number;
  read: number;
  /** Wrote back within 3 days of receiving it (a person: the phone's own answers aside). */
  replied: number;
  /** Only the phone answered on its own (greeting/away message, a bot): not counted in replied (v41). */
  autoReplied: number;
  /** Unsubscribed after receiving it. */
  optedOut: number;
  /** Opportunities opened within 30 days of receiving it. */
  newDeals: number;
  /** Teste A/B: waiting for the winner. */
  waiting: number;
  /** Answered and showed interest: the automation "Resposta de campanha" flagged it, or the contact is "quente". */
  interested: number;
};

/**
 * The image a campaign can put on top of a template that has one: "estudo" =
 * the "Estudo exclusivo" card the CRM draws for each contact; "contato" = the
 * image the team uploaded for each contact (a folder of ready-made studies).
 */
export const CAMPAIGN_HEADER_IMAGES = [
  { id: "contato", label: "Imagem de cada contato (enviada por você)" },
  { id: "estudo", label: "Estudo exclusivo gerado pelo CRM" },
] as const;
export type CampaignHeaderImage = (typeof CAMPAIGN_HEADER_IMAGES)[number]["id"];

export function isCampaignHeaderImage(v: unknown): v is CampaignHeaderImage {
  return CAMPAIGN_HEADER_IMAGES.some((h) => h.id === v);
}

/**
 * Teste A/B (asked by Vitor, dez/2026): a second template (B) beside the
 * campaign's own (A). On start, `percent`% of who can receive it is drawn for
 * A and as many for B; the rest waits. `waitMinutes` after the last test
 * message went out, the template with more answers that keep the conversation
 * going (proportional to the messages sent; "SAIR"/"Não quero" don't count)
 * wins — a tie goes to the one fewer people left, then to A — and the server
 * sends it to everyone else on its own.
 */
export type CampaignAbConfig = {
  templateName: string | null;
  templateLanguage: string | null;
  templateBody: string | null;
  params: CampaignParam[];
  headerImage: CampaignHeaderImage | null;
  /** Share of the audience for each template (A and B each get this much). */
  percent: number;
  /** How long after the test's last message the winner is chosen. */
  waitMinutes: number;
};

export const AB_PERCENT = { min: 1, max: 45, default: 10 } as const;
export const AB_WAIT_MINUTES = { min: 15, max: 1440, default: 60 } as const;

export type AbVariant = "a" | "b";

/** One template's numbers in a Teste A/B (answers that keep the conversation going; who asked to leave). */
export type AbVariantCounts = { recipients: number; sent: number; failed: number; skipped: number; delivered: number; read: number; replies: number; optedOut: number };

export type CampaignAb = CampaignAbConfig & {
  winner: AbVariant | null;
  decidedAt: string | null;
  /** Why it won, in words (numbers at the moment of the decision). */
  decisionText: string | null;
};

export function cleanAbConfig(raw: unknown, clean: (v: unknown, max: number) => string | null, cleanParams: (v: unknown) => CampaignParam[]): CampaignAbConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const num = (v: unknown, lim: { min: number; max: number; default: number }) => {
    const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
    return Number.isInteger(n) ? Math.min(lim.max, Math.max(lim.min, n)) : lim.default;
  };
  return {
    templateName: clean(r.templateName, 200),
    templateLanguage: clean(r.templateLanguage, 20),
    templateBody: clean(r.templateBody, 2000),
    params: cleanParams(r.params),
    headerImage: isCampaignHeaderImage(r.headerImage) ? r.headerImage : null,
    percent: num(r.percent, AB_PERCENT),
    waitMinutes: num(r.waitMinutes, AB_WAIT_MINUTES),
  };
}

/**
 * Who won a Teste A/B: more answers that keep the conversation going,
 * relative to the messages each one sent (the groups are the same size, so in
 * practice it's the larger number); a tie goes to fewer people asking to
 * leave, then to A. null = neither got a message out.
 */
export function abWinner(a: Pick<AbVariantCounts, "sent" | "replies" | "optedOut">, b: Pick<AbVariantCounts, "sent" | "replies" | "optedOut">): { winner: AbVariant; why: "respostas" | "saidas" | "empate" } | null {
  if (a.sent === 0 && b.sent === 0) return null;
  if (a.sent === 0) return { winner: "b", why: "respostas" };
  if (b.sent === 0) return { winner: "a", why: "respostas" };
  // Cross-multiplied: replies/sent compared without rounding.
  const byReplies = a.replies * b.sent - b.replies * a.sent;
  if (byReplies !== 0) return { winner: byReplies > 0 ? "a" : "b", why: "respostas" };
  const byLeaving = a.optedOut * b.sent - b.optedOut * a.sent;
  if (byLeaving !== 0) return { winner: byLeaving < 0 ? "a" : "b", why: "saidas" };
  return { winner: "a", why: "empate" };
}

export type CampaignSummary = {
  id: string;
  name: string;
  status: CampaignStatus;
  /**
   * Prospecção fria: also reaches contacts with no consent on record (never
   * who opted out, archived or without a phone). Only Administrador/Gestor
   * turn it on, and the template must have the unsubscribe button.
   */
  coldOutreach: boolean;
  headerImage: CampaignHeaderImage | null;
  templateName: string | null;
  createdByName: string | null;
  startedByName: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  pauseReason: string | null;
  /** A draft set to start on its own at this time (by the server, no page open), and who set it. */
  scheduledFor: string | null;
  scheduledByName: string | null;
  /** Why the scheduled start didn't happen (the schedule was cleared). */
  scheduleError: string | null;
  /** Teste A/B: the second template and the rules (null = an ordinary campaign). */
  ab: CampaignAb | null;
  counts: CampaignCounts;
};

/** How far ahead a campaign can be scheduled. */
export const CAMPAIGN_SCHEDULE_MAX_DAYS = 60;

export type CampaignRecipient = {
  contactId: string;
  name: string;
  phone: string | null;
  /** "aguardando": in a Teste A/B, waiting for the winner. */
  status: "pendente" | "enviando" | "enviada" | "falhou" | "pulada" | "aguardando";
  /** Teste A/B: which template this person got (or gets) — "resto" = the winner, after the test. */
  variant: AbVariant | "resto" | null;
  /** Delivery status reported by WhatsApp: sent, delivered, read, failed. */
  messageStatus: string | null;
  detail: string | null;
  sentAt: string | null;
  replied: boolean;
  /** Only an automatic answer came (v41). */
  autoReplied: boolean;
  interested: boolean;
};

export type CampaignDetail = CampaignSummary & {
  templateLanguage: string | null;
  templateBody: string | null;
  params: CampaignParam[];
  audience: CampaignAudience;
  recipients: CampaignRecipient[];
  /** Teste A/B: each template's numbers, and when the winner is (or was) chosen. */
  abResults: { a: AbVariantCounts; b: AbVariantCounts; waiting: number; rest: AbVariantCounts; decideAt: string | null } | null;
};

export type AudiencePreview = {
  matched: number;
  eligible: number;
  /** Would receive it, but were taken out by hand. */
  excludedByHand: number;
  excluded: { reason: SkipReason; label: string; count: number }[];
  sample: { contactId: string; name: string; message: string | null }[];
};
