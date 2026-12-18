"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  formatBRL,
  formatPhone,
  isClosedStage,
  isPlainTemplate,
  serviceWindowRemainingMs,
  stageLabel,
  type CrmContactDetail,
  type CrmMessage,
  type CrmQuickReply,
  type CrmTeamMember,
  type CrmTemplate,
} from "@/lib/crm-types";
import { CRM_ALERT, CRM_BTN_OUTLINE, CRM_BTN_PRIMARY, CRM_INPUT, CRM_LABEL, CRM_LINK_BTN, CRM_POPOVER, CRM_SEGMENT_TRACK, crmSegment } from "./crm-styles";
import { TASK_STATE_TONE, dateTime, initials, shortDate, taskDueLabel, taskState, todaySp, windowLabel } from "./crm-format";
import { Mascot } from "./crm-brand";
import CrmDealsTasksTab from "./CrmDealsTasksTab";
import type { CrmCapabilities } from "@/lib/crm-permissions";
import CrmLostDialog from "./CrmLostDialog";
import { CrmTransferBox } from "./CrmTransfers";
import CrmFiles from "./CrmFiles";
import { WON_RESULTS, closeGroupLabel, type LostCloseGroup } from "@/lib/crm-catalog";
import CrmEndDialog from "./CrmEndDialog";
import CrmStageDialog, { needsStageDialog } from "./CrmStageDialog";
import { TemperatureChip, brDay } from "./crm-fields";
import CrmTagsEditor from "./CrmTagsEditor";
import { TagChip, TagChips, useCatalog } from "./crm-catalog-context";
import type { TaskDraft } from "./CrmTaskDialog";
import { ContactAdReferral, ContactNotes, ContactRecord, type ContactDraft } from "./CrmContactInfo";
import CrmAnalysisDialog from "./CrmAnalysisDialog";
import CrmScheduledMessages, { defaultScheduleValue } from "./CrmScheduledMessages";
import CrmLgpdBox from "./CrmLgpdBox";
import {
  CHAT_FILE_ACCEPT,
  EmojiButton,
  MAX_FILES_AT_ONCE,
  MessageBubble,
  PendingFiles,
  ReplyBar,
  VoiceRecorder,
  canRecordVoice,
  prepareChatFile,
} from "./CrmChat";

type CrmContactPanelProps = {
  contactId: string;
  team: CrmTeamMember[];
  quickReplies: CrmQuickReply[];
  onQuickRepliesChange: (next: CrmQuickReply[]) => void;
  whatsappConfigured: boolean;
  templatesConfigured: boolean;
  onClose: () => void;
  /** Something about this contact changed — the board should refetch. */
  onChanged: () => void;
  /** The contact was just moved to Ganho from this panel. */
  onWon?: (name: string) => void;
  /** Opportunity to focus (opened from a funnel card). */
  initialDealId?: string | null;
  initialTab?: "conversa" | "negocio" | "detalhes";
  currentUserId: string;
  /** Rendered inside a page column (Conversas, desktop) instead of as a slide-over dialog. */
  embedded?: boolean;
  /** Opened from Conversas: no opportunities here (dez/2026) — the second tab is only Tarefas; the funnel keeps them. */
  fromConversation?: boolean;
  /** What the viewer's CRM profile allows (the server enforces it too). */
  caps: CrmCapabilities;
  /** Opens a proposal (Propostas). */
  onOpenProposal?: (id: string) => void;
  /** Opens a task in the full task form (description, priority, history...). */
  onOpenTask?: (taskId: string) => void;
  /** Opens the task form for a new task (the conversation's "+ Tarefa"). */
  onNewTask?: (draft: TaskDraft) => void;
  /** Bumped when a task was saved in the task form: reload this contact. */
  tasksVersion?: number;
  /** Opens a client of Clientes ativos (from a won opportunity). */
  onOpenClient?: (clientId: string) => void;
  /** Conversas: the side panel open (kept by the page while switching conversations). */
  sideOpen?: boolean;
  onSideOpenChange?: (open: boolean) => void;
  /**
   * Where the panel is (dez/2026): the Central follows the conversation
   * without answering it (no composer, and reading it doesn't clear the
   * unread count); the Atendimento is where messages are sent.
   */
  mode?: "central" | "atendimento";
  /** Central: "Responder no Atendimento" — the same conversation, on the screen that answers it. */
  onReplyInAtendimento?: () => void;
  /** Atendimento → Equipe: following someone else's attendance (the button answers here, taking it over). */
  followingTeam?: boolean;
};

const PANEL_REFRESH_MS = 5_000;

/** The contact side panel's tabs (Conversas and the Atendimento). */
const SIDE_TABS = [
  { id: "geral", label: "Geral" },
  { id: "etiquetas", label: "Etiquetas" },
  { id: "tarefas", label: "Tarefas" },
  { id: "dados", label: "Dados" },
  { id: "encerrar", label: "Encerrar" },
  { id: "historico", label: "Histórico" },
] as const;
type SideTab = (typeof SIDE_TABS)[number]["id"];


async function errorFrom(res: Response, fallback: string): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  return body?.error ?? fallback;
}

function QuickReplies({
  quickReplies,
  onPick,
  onChange,
}: {
  quickReplies: CrmQuickReply[];
  onPick: (body: string) => void;
  onChange: (next: CrmQuickReply[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function add(e: FormEvent) {
    e.preventDefault();
    const res = await fetch("/api/crm/quick-replies/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title, body }),
    });
    if (!res.ok) return setError(await errorFrom(res, "Não foi possível salvar."));
    const { quickReply } = (await res.json()) as { quickReply: CrmQuickReply };
    onChange([...quickReplies, quickReply].sort((a, b) => a.title.localeCompare(b.title)));
    setTitle("");
    setBody("");
    setError(null);
  }

  async function remove(id: string) {
    const res = await fetch(`/api/crm/quick-replies/${id}/`, { method: "DELETE" });
    if (res.ok) onChange(quickReplies.filter((q) => q.id !== id));
  }

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className={CRM_BTN_OUTLINE}
      >
        Respostas rápidas
      </button>
      {open && (
        <div className={`absolute bottom-full left-0 mb-2 w-80 max-w-[85vw] z-10 p-3 ${CRM_POPOVER}`}>
          {quickReplies.length === 0 ? (
            <p className="text-[12px] text-crm-dim mb-3">Nenhuma resposta rápida ainda.</p>
          ) : (
            <ul className="mb-3 max-h-48 overflow-y-auto space-y-1">
              {quickReplies.map((q) => (
                <li key={q.id} className="flex items-start gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      onPick(q.body);
                      setOpen(false);
                    }}
                    className="flex-1 text-left rounded-lg px-2 py-1.5 hover:bg-crm-hover"
                  >
                    <span className="block text-[12.5px] font-semibold text-crm-text">{q.title}</span>
                    <span className="block text-[11.5px] text-crm-dim line-clamp-2">{q.body}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void remove(q.id)}
                    aria-label={`Excluir ${q.title}`}
                    className="text-crm-dim hover:text-crm-red px-1.5 py-1"
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
          <form onSubmit={add} className="space-y-2 border-t border-crm-line pt-3">
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Título (ex.: Boas-vindas)" aria-label="Título da resposta rápida" className={CRM_INPUT} />
            <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={2} placeholder="Texto" aria-label="Texto da resposta rápida" className={CRM_INPUT} />
            {error && <p className="text-[11.5px] text-crm-red">{error}</p>}
            <button type="submit" className="text-[12px] font-semibold text-crm-accent hover:opacity-80">
              + Salvar resposta rápida
            </button>
          </form>
        </div>
      )}
    </div>
  );
}

function TemplatePicker({
  templatesConfigured,
  onSend,
  actionLabel = "Enviar modelo",
}: {
  templatesConfigured: boolean;
  onSend: (t: CrmTemplate, params: string[]) => Promise<void>;
  actionLabel?: string;
}) {
  const [templates, setTemplates] = useState<CrmTemplate[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [chosen, setChosen] = useState("");
  const [params, setParams] = useState<string[]>([]);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (!templatesConfigured) return;
    let cancelled = false;
    fetch("/api/crm/templates/")
      .then(async (res) => {
        if (!res.ok) throw new Error(await errorFrom(res, "Não foi possível carregar os modelos."));
        // A template with an image on top only goes out through Campanhas (the image is attached there).
        return ((await res.json()) as { templates: CrmTemplate[] }).templates.filter(isPlainTemplate);
      })
      .then((list) => !cancelled && setTemplates(list))
      .catch((err: Error) => !cancelled && setLoadError(err.message));
    return () => {
      cancelled = true;
    };
  }, [templatesConfigured]);

  if (!templatesConfigured) {
    return <p className="text-[12px] text-crm-dim">Para listar os modelos aprovados, configure WHATSAPP_BUSINESS_ACCOUNT_ID no servidor.</p>;
  }
  if (loadError) return <p className="text-[12px] text-crm-red">{loadError}</p>;
  if (!templates) return <p className="text-[12px] text-crm-dim">Carregando modelos...</p>;
  if (templates.length === 0) return <p className="text-[12px] text-crm-dim">Nenhum modelo aprovado ainda. Crie e envie para aprovação no WhatsApp Manager.</p>;

  const template = templates.find((t) => `${t.name}|${t.language}` === chosen) ?? null;

  return (
    <div className="space-y-2">
      <select
        value={chosen}
        onChange={(e) => {
          setChosen(e.target.value);
          const t = templates.find((x) => `${x.name}|${x.language}` === e.target.value);
          setParams(Array.from({ length: t?.bodyParamCount ?? 0 }, () => ""));
        }}
        aria-label="Modelo de mensagem"
        className={`${CRM_INPUT}`}
      >
        <option value="">Escolha um modelo aprovado</option>
        {templates.map((t) => (
          <option key={`${t.name}|${t.language}`} value={`${t.name}|${t.language}`}>
            {t.name} ({t.language})
          </option>
        ))}
      </select>
      {template?.bodyText && <p className="text-[12px] text-crm-dim whitespace-pre-wrap rounded-lg bg-crm-sunken border border-crm-line px-3 py-2">{template.bodyText}</p>}
      {params.map((value, i) => (
        <input
          key={i}
          value={value}
          onChange={(e) => setParams((ps) => ps.map((p, j) => (j === i ? e.target.value : p)))}
          placeholder={`Valor para {{${i + 1}}}`}
          aria-label={`Valor para o campo ${i + 1} do modelo`}
          className={CRM_INPUT}
        />
      ))}
      <button
        type="button"
        disabled={!template || sending || params.some((p) => !p.trim())}
        onClick={async () => {
          if (!template) return;
          setSending(true);
          await onSend(template, params);
          setSending(false);
          setChosen("");
          setParams([]);
        }}
        className={CRM_BTN_PRIMARY}
      >
        {sending ? "Enviando..." : actionLabel}
      </button>
    </div>
  );
}

export default function CrmContactPanel({
  contactId,
  team,
  quickReplies,
  onQuickRepliesChange,
  whatsappConfigured,
  templatesConfigured,
  onClose,
  onChanged,
  onWon,
  initialDealId = null,
  initialTab = "conversa",
  currentUserId,
  embedded = false,
  fromConversation = false,
  caps: baseCaps,
  onOpenTask,
  onNewTask,
  tasksVersion = 0,
  onOpenClient,
  onOpenProposal,
  sideOpen: sideOpenProp,
  onSideOpenChange,
  mode = "central",
  onReplyInAtendimento,
  followingTeam = false,
}: CrmContactPanelProps) {
  const replying = mode === "atendimento";
  const { label, tag: tagById, tagGroups, stages, stageDot } = useCatalog();
  const [newDealFromChat, setNewDealFromChat] = useState(false);
  const [busyAttendance, setBusyAttendance] = useState(false);
  const [detail, setDetail] = useState<CrmContactDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Evolução v1.0: someone else's lead is read-only for who can't act on other people's leads (a Comercial).
  const mayAct = !detail || baseCaps.actOnAllLeads || !detail.ownerId || detail.ownerId === currentUserId;
  const caps: CrmCapabilities = mayAct
    ? baseCaps
    : { ...baseCaps, editPipeline: false, sendWhatsApp: false, editContacts: false, archiveContacts: false, editClients: false, useAi: false };
  const [actionError, setActionError] = useState<string | null>(null);
  /** Dados do contato being edited, not saved yet. */
  const [recordDraft, setRecordDraft] = useState<ContactDraft | null>(null);
  const [note, setNote] = useState("");
  /** Conversas: the side panel with everything about the contact (and the errors of what is done there). */
  const [sideOpenOwn, setSideOpenOwn] = useState(false);
  const sideOpen = sideOpenProp ?? sideOpenOwn;
  const [panelError, setPanelError] = useState<string | null>(null);
  const setSideError = fromConversation ? setPanelError : setActionError;
  const sideCloseRef = useRef<HTMLButtonElement | null>(null);
  /** The side panel's tab (Vitor, dez/2026: menus instead of one long scroll). */
  const [sideTab, setSideTab] = useState<SideTab>("geral");
  const [tab, setTab] = useState<"conversa" | "negocio" | "detalhes">(initialTab);
  const [dealPick, setDealPick] = useState<string | null>(initialDealId);
  const [lostPending, setLostPending] = useState<string | null>(null);
  const [analysisOpen, setAnalysisOpen] = useState(false);
  const [stagePending, setStagePending] = useState<string | null>(null);
  /** Encerrar atendimento (dez/2026): the "como terminou" dialog, then the opportunity's tabulação that always ends the contact. */
  const [endOpen, setEndOpen] = useState(false);
  const [forceEnd, setForceEnd] = useState(false);
  const [lostGroup, setLostGroup] = useState<LostCloseGroup | undefined>(undefined);
  const [text, setText] = useState("");
  /** Enter was pressed on a conversation someone else attends: say how to take it over. */
  const [takeoverHint, setTakeoverHint] = useState(false);
  const [sending, setSending] = useState(false);
  const [showTemplates, setShowTemplates] = useState(false);
  /** Mensagem agendada: null = send now; else the datetime-local value to send at. */
  const [scheduleAt, setScheduleAt] = useState<string | null>(null);
  const [scheduledVersion, setScheduledVersion] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const messagesRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  /** Photos, videos or documents picked with the clip, pasted or dropped: they go out with the text as the first one's caption. */
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  /** WhatsApp's "Responder": the message the next one answers (quoted). */
  const [replyingTo, setReplyingTo] = useState<CrmMessage | null>(null);
  /**
   * Enter shows the message at once (Vitor, dez/2026: sending felt slow): it
   * waits here with a clock until WhatsApp takes it (then the sent tick),
   * and until the conversation reloads with the real one (`realId`). The
   * messages go out one after the other, in order.
   */
  const [outbox, setOutbox] = useState<(CrmMessage & { realId?: string })[]>([]);
  const sendChain = useRef<Promise<unknown>>(Promise.resolve());
  const tempSeq = useRef(0);
  const [recording, setRecording] = useState(false);
  const [dragging, setDragging] = useState(false);
  /** A quoted message just jumped to: highlighted for a moment. */
  const [highlightId, setHighlightId] = useState<string | null>(null);
  /** The last time "digitando…" was shown to the contact (it lasts ~25 s on their side). */
  const lastTypingAt = useRef(0);
  /** The newest message of the contact already marked as read on WhatsApp. */
  const readMarked = useRef<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/crm/contacts/${contactId}/${replying ? "" : "?peek=1"}`);
    if (!res.ok) {
      setLoadError(await errorFrom(res, "Não foi possível abrir o contato."));
      return;
    }
    const { contact } = (await res.json()) as { contact: CrmContactDetail };
    setDetail(contact);
    // The ones already in the conversation leave the outbox.
    setOutbox((o) => (o.some((t) => t.realId) ? o.filter((t) => !t.realId || !contact.messages.some((m) => m.id === t.realId)) : o));
    setLoadError(null);
    setNow(Date.now());
  }, [contactId, replying]);

  // Refreshes only while the tab is visible (each refresh downloads the whole
  // conversation); coming back to the tab refreshes at once.
  useEffect(() => {
    let cancelled = false;
    const tick = () => {
      if (!cancelled) void load();
    };
    tick();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") tick();
    }, PANEL_REFRESH_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") tick();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load, tasksVersion]);

  // Opening the panel already marked the messages as read server-side.
  useEffect(() => {
    if (detail) onChanged();
    // only once, when the contact first loads
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail?.id]);

  // The reply box starts at two lines and grows with the text (up to ~8 lines), so the messages keep the room.
  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [text]);

  const messageCount = detail?.messages.length ?? 0;
  useEffect(() => {
    const el = messagesRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messageCount, tab]);

  // Escape closes the side panel first (Conversas), then the slide-over; an embedded panel is part of the page.
  // A dialog over it (encerrar, tarefa, resumo…) takes its own Escape.
  const asideRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (embedded && !sideOpen) return;
    function onKey(e: globalThis.KeyboardEvent) {
      if (e.key !== "Escape") return;
      const overUs = Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"]')).some((d) => d !== asideRef.current);
      if (overUs) return;
      if (sideOpen) {
        if (onSideOpenChange) onSideOpenChange(false);
        else setSideOpenOwn(false);
      } else onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose, embedded, sideOpen, onSideOpenChange]);

  /** Opens or closes the side panel (Conversas); `tab` opens it on that tab. */
  function toggleSide(open: boolean, tab?: SideTab) {
    if (onSideOpenChange) onSideOpenChange(open);
    else setSideOpenOwn(open);
    if (!open) return;
    if (tab) setSideTab(tab);
    requestAnimationFrame(() => sideCloseRef.current?.focus({ preventScroll: true }));
  }

  async function patch(body: Record<string, unknown>) {
    const res = await fetch(`/api/crm/contacts/${contactId}/`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      setSideError(await errorFrom(res, "Não foi possível salvar."));
      return false;
    }
    setSideError(null);
    await load();
    onChanged();
    return true;
  }

  async function send(body: Record<string, unknown>) {
    if (scheduleAt !== null) return schedule(body);
    setSending(true);
    // Someone else attending: the button says "Assumir e responder", so sending takes the conversation over.
    const res = await fetch(`/api/crm/contacts/${contactId}/messages/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, takeover: attendedByOther }),
    });
    setSending(false);
    if (!res.ok) {
      setActionError(await errorFrom(res, "Não foi possível enviar."));
      return false;
    }
    setActionError(null);
    await load();
    onChanged();
    return true;
  }

  /** Agendar: the same message, to go out at the chosen time (the server checks every rule again then). */
  async function schedule(body: Record<string, unknown>) {
    const at = scheduleAt ? new Date(scheduleAt) : null;
    if (!at || Number.isNaN(at.getTime())) {
      setActionError("Escolha a data e a hora do envio.");
      return false;
    }
    setSending(true);
    const res = await fetch(`/api/crm/contacts/${contactId}/scheduled-messages/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, sendAt: at.toISOString() }),
    });
    setSending(false);
    if (!res.ok) {
      setActionError(await errorFrom(res, "Não foi possível agendar."));
      return false;
    }
    setActionError(null);
    setScheduleAt(null);
    setScheduledVersion((v) => v + 1);
    await load();
    return true;
  }

  async function sendText(e?: FormEvent) {
    e?.preventDefault();
    if (pendingFiles.length > 0) {
      await sendPendingFiles();
      return;
    }
    if (!text.trim()) return;
    if (replyingTo && scheduleAt !== null) {
      setActionError("Uma resposta citando uma mensagem não pode ser agendada: tire a citação ou envie agora.");
      return;
    }
    const body: Record<string, unknown> = { kind: "text", body: text };
    if (replyingTo) body.replyTo = replyingTo.id;
    if (scheduleAt !== null) {
      if (await send(body)) {
        setText("");
        setReplyingTo(null);
      }
      return;
    }
    // Shown at once; sent in the background, after the ones before it.
    const quoted = replyingTo;
    const temp: CrmMessage & { realId?: string } = {
      id: `tmp-${contactId}-${(tempSeq.current += 1)}`,
      direction: "out",
      type: "text",
      body: text.trim(),
      mediaId: null,
      mediaMime: null,
      fileId: null,
      fileName: null,
      templateName: null,
      status: "pending",
      error: null,
      sentByName: null,
      campaignName: null,
      createdAt: new Date().toISOString(),
      replyTo: quoted
        ? { missing: false, id: quoted.id, direction: quoted.direction, type: quoted.type, body: quoted.body, fileName: quoted.fileName, templateName: quoted.templateName }
        : null,
      forwarded: false,
      autoReply: false,
      reactionIn: null,
      reactionOut: null,
      waActionable: false,
    };
    const takeover = attendedByOther;
    setOutbox((o) => [...o, temp]);
    setText("");
    setReplyingTo(null);
    setActionError(null);
    setTakeoverHint(false);
    sendChain.current = sendChain.current.then(async () => {
      const res = await fetch(`/api/crm/contacts/${contactId}/messages/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, takeover }),
      }).catch(() => null);
      if (!res || !res.ok) {
        // Not sent: back to the box (before whatever was typed since), with the reason.
        setActionError(res ? await errorFrom(res, "Não foi possível enviar.") : "Sem conexão: a mensagem não foi enviada.");
        setOutbox((o) => o.filter((t) => t.id !== temp.id));
        setText((t) => (t.trim() ? `${temp.body}\n${t}` : temp.body ?? ""));
        if (quoted) setReplyingTo((r) => r ?? quoted);
        return;
      }
      // Sent: the clock becomes the sent tick at once; the conversation
      // reloads behind it, and the next message in line doesn't wait for that.
      const { id: realId } = (await res.json().catch(() => ({}))) as { id?: string };
      if (realId) setOutbox((o) => o.map((t) => (t.id === temp.id ? { ...t, realId, status: "sent" } : t)));
      else setOutbox((o) => o.filter((t) => t.id !== temp.id));
      void load().then(onChanged, () => {});
    });
  }

  /**
   * Photo, video, document or voice message on WhatsApp — a new one (photos
   * and documents are kept in Anexos after they go out) or one already in
   * Anexos. Only with the 24h window open; answers the quoted message, if any.
   */
  async function sendFile(what: { file: File; caption: string } | { voice: Blob } | { fileId: string }): Promise<boolean> {
    if (scheduleAt !== null) {
      setActionError("Arquivos e áudios não são agendados: envie agora ou tire o agendamento.");
      return false;
    }
    setSending(true);
    let res: Response;
    try {
      if ("fileId" in what) {
        res = await fetch(`/api/crm/contacts/${contactId}/messages/file/`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fileId: what.fileId, takeover: attendedByOther }),
        });
      } else {
        const form = new FormData();
        if ("voice" in what) form.set("voice", what.voice, "voz");
        else {
          form.set("file", what.file);
          form.set("caption", what.caption.trim());
        }
        form.set("takeover", String(attendedByOther));
        if (replyingTo) form.set("replyTo", replyingTo.id);
        res = await fetch(`/api/crm/contacts/${contactId}/messages/file/`, { method: "POST", body: form });
      }
    } catch {
      setSending(false);
      setActionError("Sem conexão com o CRM agora. Confira a internet e tente de novo.");
      return false;
    }
    setSending(false);
    if (!res.ok) {
      setActionError(await errorFrom(res, res.status === 413 ? "Arquivo grande demais: o limite é 4 MB." : "Não foi possível enviar o arquivo."));
      return false;
    }
    setActionError(null);
    setReplyingTo(null);
    await load();
    onChanged();
    return true;
  }

  /** The waiting files, one after the other (the text goes as the first one's caption). Stops at the first that fails, keeping the rest. */
  async function sendPendingFiles() {
    const queue = [...pendingFiles];
    let caption = text;
    while (queue.length > 0) {
      if (!(await sendFile({ file: queue[0], caption }))) {
        setPendingFiles(queue);
        setText(caption);
        return;
      }
      queue.shift();
      caption = "";
      setPendingFiles([...queue]);
      setText("");
    }
  }

  /** Files from the clip, a paste or a drop: photos reduced like WhatsApp does, the rest checked. */
  async function addFiles(list: File[]) {
    if (list.length === 0) return;
    const room = MAX_FILES_AT_ONCE - pendingFiles.length;
    if (room <= 0) return setActionError(`Até ${MAX_FILES_AT_ONCE} arquivos por vez.`);
    const results = await Promise.all(list.slice(0, room).map((f) => prepareChatFile(f)));
    const ready = results.flatMap((r) => ("file" in r ? [r.file] : []));
    const errors = results.flatMap((r) => ("error" in r ? [r.error] : []));
    if (list.length > room) errors.push(`Até ${MAX_FILES_AT_ONCE} arquivos por vez: os demais ficaram de fora.`);
    setActionError(errors.length ? errors.join(" ") : null);
    if (ready.length) {
      setPendingFiles((cur) => [...cur, ...ready]);
      composerRef.current?.focus();
    }
  }

  /** WhatsApp's long-press reaction (an empty emoji takes it off). */
  async function react(m: CrmMessage, emoji: string) {
    const res = await fetch(`/api/crm/contacts/${contactId}/messages/react/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messageId: m.id, emoji, takeover: attendedByOther }),
    }).catch(() => null);
    if (!res) return setActionError("Sem conexão com o CRM agora. Confira a internet e tente de novo.");
    if (!res.ok) return setActionError(await errorFrom(res, "Não foi possível reagir."));
    setActionError(null);
    await load();
  }

  async function notAuto(m: CrmMessage) {
    const res = await fetch(`/api/crm/contacts/${contactId}/messages/not-auto/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messageId: m.id }),
    }).catch(() => null);
    if (!res) return setActionError("Sem conexão com o CRM agora. Confira a internet e tente de novo.");
    if (!res.ok) return setActionError(await errorFrom(res, "Não foi possível marcar a mensagem."));
    setActionError(null);
    await load();
  }

  function jumpTo(id: string) {
    const el = document.getElementById(`msg-${id}`);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    setHighlightId(id);
    setTimeout(() => setHighlightId((cur) => (cur === id ? null : cur)), 1600);
  }

  function insertEmoji(emoji: string) {
    const el = composerRef.current;
    const at = el ? el.selectionStart : text.length;
    const to = el ? el.selectionEnd : text.length;
    setText((t) => t.slice(0, at) + emoji + t.slice(to));
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      el.setSelectionRange(at + emoji.length, at + emoji.length);
    });
  }

  /** "digitando…" on the contact's phone while someone writes the answer (at most every 20 s; best effort). */
  function showTyping() {
    if (Date.now() - lastTypingAt.current < 20_000) return;
    lastTypingAt.current = Date.now();
    void fetch(`/api/crm/contacts/${contactId}/messages/read/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ typing: true }),
    }).catch(() => {});
  }


  /** Atendimento: assume / transfer / end. */
  async function attendance(body: Record<string, unknown>) {
    setBusyAttendance(true);
    const res = await fetch(`/api/crm/contacts/${contactId}/attendance/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    setBusyAttendance(false);
    if (!res.ok) return setSideError(await errorFrom(res, "Não foi possível mudar o atendimento."));
    setSideError(null);
    await load();
    onChanged();
  }

  async function attendanceTag(method: "POST" | "DELETE", tagId: string) {
    const res = await fetch(`/api/crm/contacts/${contactId}/tags/${method === "DELETE" ? `?tagId=${encodeURIComponent(tagId)}` : ""}`, {
      method,
      headers: method === "POST" ? { "Content-Type": "application/json" } : undefined,
      body: method === "POST" ? JSON.stringify({ tagId }) : undefined,
    });
    if (!res.ok) return setSideError(await errorFrom(res, "Não foi possível mudar a etiqueta."));
    setSideError(null);
    await load();
    onChanged();
  }

  const attendedByOther = Boolean(detail?.attendantId && detail.attendantId !== currentUserId);
  /** Someone else's conversation changes hands only by a transfer, or by an Administrador/Gestor (Vitor, dez/2026). */
  const blockedByOther = attendedByOther && !caps.assignAnyOwner;
  const windowOpen = detail ? serviceWindowRemainingMs(detail.lastInboundAt, now) > 0 : false;
  const canSendHere = Boolean(replying && detail && caps.sendWhatsApp && detail.phone && whatsappConfigured && !detail.conversationHidden);

  // Like WhatsApp Web with the chat open: the contact's new messages get the
  // blue ticks on their phone — only while this tab is in view, and only for
  // who answers conversations.
  const newestUnread = detail?.messages.findLast((m) => m.direction === "in" && m.status === "received")?.id ?? null;
  useEffect(() => {
    if (!canSendHere || !newestUnread || readMarked.current === newestUnread) return;
    const mark = () => {
      if (document.visibilityState !== "visible" || readMarked.current === newestUnread) return;
      readMarked.current = newestUnread;
      void fetch(`/api/crm/contacts/${contactId}/messages/read/`, { method: "POST" }).catch(() => {});
    };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [canSendHere, newestUnread, contactId]);
  const win = detail ? windowLabel(detail.lastInboundAt, now) : null;
  // The opportunity the header acts on: the one picked, else the first open one, else the latest.
  const deal =
    detail?.deals.find((d) => d.id === dealPick) ?? detail?.deals.find((d) => !isClosedStage(d.stage)) ?? detail?.deals[0] ?? null;
  const nextTask = detail?.tasks.find((t) => !t.doneAt) ?? null;
  const openDeal = detail?.deals.find((d) => !isClosedStage(d.stage)) ?? null;

  async function endContact(fields: { group: string; reason: string; note: string }) {
    const res = await fetch(`/api/crm/contacts/${contactId}/ending/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(fields),
    });
    if (!res.ok) {
      setSideError(await errorFrom(res, "Não foi possível encerrar o atendimento."));
      return;
    }
    setEndOpen(false);
    setSideError(null);
    await load();
    onChanged();
  }

  async function reopenContact() {
    const res = await fetch(`/api/crm/contacts/${contactId}/ending/`, { method: "DELETE" });
    if (!res.ok) return setSideError(await errorFrom(res, "Não foi possível reabrir."));
    setSideError(null);
    await load();
    onChanged();
  }

  async function patchDeal(body: Record<string, unknown>): Promise<boolean> {
    if (!deal) return false;
    const res = await fetch(`/api/crm/deals/${deal.id}/`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      setSideError(await errorFrom(res, "Não foi possível salvar."));
      return false;
    }
    setSideError(null);
    await load();
    onChanged();
    return true;
  }

  const frame = (content: ReactNode) => (
    <>
      {!embedded && <div className="fixed inset-0 z-30 bg-black/40" onClick={onClose} aria-hidden="true" />}
      <aside
        ref={asideRef}
        role={embedded ? "region" : "dialog"}
        aria-modal={embedded ? undefined : true}
        aria-label={detail ? `Contato ${detail.name}` : "Contato"}
        className={
          embedded
            ? "h-full w-full min-h-0 bg-crm-raised text-crm-text flex flex-col"
            : "fixed inset-y-0 right-0 z-40 w-full sm:w-[540px] bg-crm-raised text-crm-text border-l border-crm-line shadow-[var(--crm-shadow-lg)] flex flex-col"
        }
      >
        {content}
      </aside>
    </>
  );

  if (!detail) {
    return frame(
      <div className="p-6 flex-1 flex flex-col">
        <button type="button" onClick={onClose} className="self-start text-[12.5px] text-crm-dim hover:text-crm-text">
          ← Fechar
        </button>
        <div className="flex-1 flex flex-col items-center justify-center text-center gap-3">
          <Mascot name={loadError ? "titanDoubt" : "titanLoading"} decorative className={`h-36 w-auto ${loadError ? "" : "animate-pulse"}`} />
          <p className={`text-[13px] ${loadError ? "text-crm-red" : "text-crm-dim"}`}>{loadError ?? "Carregando contato..."}</p>
        </div>
      </div>
    );
  }

  const reload = () => {
    void load();
    onChanged();
  };
  const recentlyBack = Boolean(!detail.endedAt && detail.returnedAt && now - Date.parse(detail.returnedAt) < 7 * 86_400_000);

  /** Base de prospecção (v38): imported for a campaign and hasn't answered — not a lead yet. */
  const cold = Boolean(detail.prospectSince && !detail.leadAt);

  /** Base de prospecção · Encerrado · Voltou · Descadastrado · Arquivado. */
  const statusBadges =
    cold || detail.endedAt || recentlyBack || detail.optedOutAt || detail.archivedAt ? (
      <>
        {cold && (
          <span
            title="Importado para campanhas: ainda não é lead (fora do Painel, do Funil e dos relatórios). Vira lead quando responder no WhatsApp."
            className="text-[10.5px] font-semibold px-2 py-0.5 rounded-full bg-crm-sunken text-crm-dim border border-crm-line"
          >
            Base de prospecção
          </span>
        )}
        {detail.endedAt && <span className="text-[10.5px] font-semibold px-2 py-0.5 rounded-full bg-crm-sunken text-crm-dim border border-crm-line">Encerrado</span>}
        {recentlyBack && (
          <span title="Escreveu de novo depois de encerrado" className="text-[10.5px] font-semibold px-2 py-0.5 rounded-full bg-crm-green/10 text-crm-green border border-crm-green/25">
            Voltou
          </span>
        )}
        {detail.optedOutAt && (
          <span className="inline-flex items-center gap-1.5 text-[10.5px] font-semibold px-2 py-0.5 rounded-full bg-crm-red/10 text-crm-red border border-crm-red/25">
            Descadastrado
            {/* Asked by Vitor, dez/2026: someone said "não quero" and then wanted it — undone right here, in the Atendimento too. */}
            {caps.editContacts && (
              <button
                type="button"
                onClick={() => void patch({ optedOut: false })}
                aria-label="Remover descadastro"
                title="A pessoa voltou a querer contato: tira o descadastro (volta a poder receber campanhas)"
                className="underline underline-offset-2 hover:opacity-80"
              >
                remover
              </button>
            )}
          </span>
        )}
        {detail.archivedAt && <span className="text-[10.5px] font-semibold px-2 py-0.5 rounded-full bg-crm-sunken text-crm-dim border border-crm-line">Arquivado</span>}
      </>
    ) : null;

  /** Temperatura · Decisor · Retorno (· etiquetas). */
  const infoChips = (withTags: boolean) =>
    (withTags && detail.tagIds.length > 0) || detail.temperature || detail.returnAt || detail.isDecisionMaker ? (
      <>
        <TemperatureChip value={detail.temperature} />
        {detail.isDecisionMaker && <span className="text-[10.5px] font-semibold px-1.5 py-px rounded-full bg-crm-violet/10 text-crm-violet border border-crm-violet/25">Decisor</span>}
        {detail.returnAt && (
          <span
            className={`text-[10.5px] font-medium px-1.5 py-px rounded-full border ${
              detail.returnAt < todaySp() ? "bg-crm-amber/10 text-crm-amber border-crm-amber/30" : "bg-crm-sunken text-crm-dim border-crm-line"
            }`}
          >
            Retorno {brDay(detail.returnAt)}
          </span>
        )}
        {withTags && <TagChips ids={detail.tagIds} max={4} />}
      </>
    ) : null;

  // The lead summary (IA) lives with the Central's tools: not for who works only in the Atendimento.
  const summaryButton = mayAct && caps.useCentral ? (
    <button
      type="button"
      onClick={() => setAnalysisOpen(true)}
      aria-label="Resumo do lead"
      title="Resumo do lead: dados, cálculos e leitura da IA"
      className="shrink-0 text-[11.5px] font-semibold px-2.5 py-1 rounded-full border border-crm-violet/40 text-crm-violet hover:bg-crm-violet/[0.06]"
    >
      Resumo
    </button>
  ) : null;

  const transferBox = <CrmTransferBox detail={detail} currentUserId={currentUserId} caps={baseCaps} mayAct={mayAct} team={team} onChanged={reload} />;

  const endedBanner = detail.endedAt ? (
    <div role="status" aria-label="Atendimento encerrado" className="rounded-xl border border-crm-line bg-crm-sunken px-3 py-2 text-[12px] flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className="min-w-0 flex-1">
        <strong className="font-semibold">Atendimento encerrado</strong> em {dateTime(detail.endedAt)}
        {detail.endedByName ? ` por ${detail.endedByName}` : ""} · {closeGroupLabel(detail.endedGroup)}
        {detail.endedReason ? ` · ${label(detail.endedGroup === "positivo" ? "won_reason" : "lost_reason", detail.endedReason)}` : ""}
        {detail.endedNote ? ` (${detail.endedNote})` : ""}
        <span className="block text-crm-dim">Fora de Contatos, do funil e de Conversas até escrever de novo.</span>
      </span>
      {caps.editPipeline && (
        <button type="button" onClick={() => void reopenContact()} className={`${CRM_LINK_BTN} !text-[12px]`}>
          Reabrir
        </button>
      )}
    </div>
  ) : null;

  /** The opportunity the panel acts on: stage, owner, value and how it closed. `stacked`: one field per line (the side panel). */
  const dealCard = (stacked: boolean) => {
    if (!deal) {
      return (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-crm-line-strong px-3 py-2.5">
          <span className="text-[12.5px] text-crm-dim">Sem oportunidade no funil.</span>
          {caps.editPipeline && !fromConversation && (
            <button type="button" onClick={() => setTab("negocio")} className={CRM_LINK_BTN}>
              + Criar oportunidade
            </button>
          )}
        </div>
      );
    }
    const fieldLabel = stacked ? `${CRM_LABEL} block mb-1` : `${CRM_LABEL} hidden 2xl:inline`;
    const field = stacked ? "block" : "flex items-center gap-1.5";
    const select = stacked
      ? `${CRM_INPUT} !py-1.5 !text-[12.5px] disabled:opacity-70`
      : `${CRM_INPUT} !w-auto max-w-[11rem] !py-1 !text-[12.5px] disabled:opacity-70`;
    return (
      <div className="rounded-xl border border-crm-line bg-crm-sunken px-2.5 py-2 space-y-1.5">
        <div className={stacked ? "space-y-2" : "flex flex-wrap items-center gap-x-3 gap-y-2"}>
          <div className="flex items-center gap-2 min-w-[8rem] flex-1">
            <span className={`h-2.5 w-2.5 rounded-full shrink-0 ${stageDot(deal.stage)}`} aria-hidden="true" />
            {detail.deals.length > 1 ? (
              <select
                value={deal.id}
                onChange={(e) => setDealPick(e.target.value)}
                aria-label="Oportunidade"
                className="min-w-0 flex-1 bg-transparent text-[13px] font-semibold text-crm-text focus:outline-none truncate"
              >
                {detail.deals.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title} · {stageLabel(d.stage)}
                  </option>
                ))}
              </select>
            ) : (
              <span className="min-w-0 flex-1 text-[13px] font-semibold truncate">{deal.title}</span>
            )}
            <span className="text-[13px] font-semibold tabular-nums" title={deal.negotiatedCents !== null ? "Valor negociado" : "Valor estimado"}>
              {formatBRL(deal.negotiatedCents ?? deal.valueCents) || <span className="text-crm-faint font-normal">sem valor</span>}
            </span>
          </div>
          <label className={field}>
            <span className={fieldLabel}>Etapa</span>
            <select
              value={deal.stage}
              onChange={async (e) => {
                const stage = e.target.value;
                if (stage === "perdido") return setLostPending(deal.id);
                if (needsStageDialog(deal, stage)) return setStagePending(stage);
                await patchDeal({ stage });
              }}
              aria-label="Etapa da oportunidade"
              title="Etapa da oportunidade"
              disabled={!caps.editPipeline || !caps.useCentral}
              className={select}
            >
              {stages(deal.stage).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
          <label className={field}>
            <span className={fieldLabel}>Responsável</span>
            <select
              value={deal.ownerId ?? ""}
              onChange={(e) => void patchDeal({ ownerId: e.target.value || null })}
              aria-label="Responsável pela oportunidade"
              title="Responsável pela oportunidade"
              disabled={!caps.editPipeline || !caps.useCentral}
              className={select}
            >
              <option value="">Sem responsável</option>
              {(caps.assignAnyOwner ? team : team.filter((m) => m.id === currentUserId || m.id === deal.ownerId)).map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        {(deal.service || deal.temperature !== detail.temperature || (deal.negotiatedCents !== null && deal.valueCents !== null)) && (
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-crm-dim">
            {/* the deal's own temperature, when it differs from the contact's (shown above) */}
            {deal.temperature !== detail.temperature && <TemperatureChip value={deal.temperature} />}
            {deal.service && <span>{label("service", deal.service)}</span>}
            {deal.negotiatedCents !== null && deal.valueCents !== null && <span className="tabular-nums">estimado {formatBRL(deal.valueCents)}</span>}
          </p>
        )}
        {deal.stage === "ganho" && (
          <p className="text-[11.5px] text-crm-green">
            {WON_RESULTS.find((r) => r.id === deal.wonResult)?.label ?? "Venda realizada"}
            {deal.wonReason ? `: ${label("won_reason", deal.wonReason)}` : ""}
            {deal.wonNote ? ` · ${deal.wonNote}` : ""}
            {deal.closedByName ? <span className="text-crm-faint"> · encerrada por {deal.closedByName}</span> : null}
          </p>
        )}
        {deal.stage === "perdido" && deal.lostReason && (
          <p className={`text-[11.5px] ${deal.closeGroup === "futuro" ? "text-crm-amber" : "text-crm-red"}`}>
            {closeGroupLabel(deal.closeGroup)}: {label("lost_reason", deal.lostReason)}
            {deal.closeGroup === "futuro" && deal.returnOn ? ` · retomar em ${brDay(deal.returnOn)}` : ""}
            {deal.lostNote ? ` · ${deal.lostNote}` : ""}
            {deal.closedByName ? <span className="text-crm-faint"> · encerrada por {deal.closedByName}</span> : null}
          </p>
        )}
      </div>
    );
  };

  const dialogs = (
    <>
      {analysisOpen && <CrmAnalysisDialog request={{ kind: "lead", contactId }} onClose={() => setAnalysisOpen(false)} />}
      {stagePending && deal && (
        <CrmStageDialog
          deal={deal}
          stage={stagePending}
          canCustomize={caps.customize}
          endContact={forceEnd ? "force" : "ask"}
          onCancel={() => {
            setStagePending(null);
            setForceEnd(false);
          }}
          onConfirm={async (fields) => {
            const stage = stagePending;
            setStagePending(null);
            setForceEnd(false);
            if ((await patchDeal({ stage, ...fields })) && stage === "ganho") onWon?.(deal.title);
          }}
        />
      )}
      {lostPending && deal && (
        <CrmLostDialog
          dealTitle={deal.title}
          reopening={deal.stage === "ganho"}
          initialGroup={lostGroup}
          endContact={forceEnd ? "force" : "ask"}
          onCancel={() => {
            setLostPending(null);
            setForceEnd(false);
            setLostGroup(undefined);
          }}
          onConfirm={async (fields) => {
            setLostPending(null);
            setForceEnd(false);
            setLostGroup(undefined);
            await patchDeal({ stage: "perdido", ...fields });
          }}
        />
      )}
      {endOpen && (
        <CrmEndDialog
          contactName={detail.name}
          hasOpenDeal={Boolean(openDeal)}
          onCancel={() => setEndOpen(false)}
          onEnd={endContact}
          onPick={(group) => {
            setEndOpen(false);
            if (!openDeal) return;
            setDealPick(openDeal.id);
            setForceEnd(true);
            if (group === "positivo") setStagePending("ganho");
            else {
              setLostGroup(group);
              setLostPending(openDeal.id);
            }
          }}
        />
      )}
    </>
  );

  const attendanceText = (
    <span className={attendedByOther ? "text-crm-amber font-medium" : "text-crm-dim"}>
      {!detail.attendantId
        ? "Ninguém está atendendo."
        : `${detail.attendantId === currentUserId ? "Você está atendendo" : `${detail.attendantName} está atendendo`}${
            detail.attendantSince ? ` desde ${dateTime(detail.attendantSince)}` : ""
          }.`}
    </span>
  );

  /** Assumir · Transferir para… · Liberar. */
  const attendanceActions = (
    <>
      {caps.sendWhatsApp && detail.attendantId !== currentUserId && !blockedByOther && (
        <button type="button" disabled={busyAttendance} onClick={() => void attendance({ action: "assume" })} className={`${CRM_LINK_BTN} !text-[12px]`}>
          Assumir
        </button>
      )}
      {caps.sendWhatsApp && blockedByOther && <span className="text-[12px] text-crm-dim">Para ficar com ela, peça para {detail.attendantName} transferir.</span>}
      {caps.sendWhatsApp && (detail.attendantId === currentUserId || !detail.attendantId || caps.assignAnyOwner) && (
        <select
          value=""
          disabled={busyAttendance}
          onChange={(e) => e.target.value && void attendance({ action: "transfer", toUserId: e.target.value })}
          aria-label="Transferir atendimento"
          className="rounded-full border border-crm-line bg-crm-card px-2 py-0.5 text-[12px] text-crm-dim max-w-[9.5rem]"
        >
          <option value="">Transferir para…</option>
          {team
            .filter((m) => m.id !== detail.attendantId)
            .map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
        </select>
      )}
      {caps.sendWhatsApp && detail.attendantId && (detail.attendantId === currentUserId || caps.assignAnyOwner) && (
        <button
          type="button"
          disabled={busyAttendance}
          onClick={() => void attendance({ action: "end" })}
          title="Deixa a conversa sem ninguém atendendo (continua nas listas)"
          className="text-[12px] text-crm-dim hover:text-crm-text"
        >
          Liberar
        </button>
      )}
    </>
  );

  const windowChip = win ? (
    <span className="px-2.5 py-1 rounded-full bg-crm-green/10 text-crm-green border border-crm-green/25 font-medium whitespace-nowrap">Janela de 24h: {win}</span>
  ) : (
    <span className="px-2.5 py-1 rounded-full bg-crm-sunken text-crm-dim border border-crm-line whitespace-nowrap">Janela de 24h fechada</span>
  );

  const contactLine = `${detail.phone ? formatPhone(detail.phone) : detail.email ?? "Sem contato"}${detail.company ? ` · ${detail.company}` : ""}`;

  const files = (
    <CrmFiles
      target={{ contactId: detail.id }}
      canEdit={caps.editContacts}
      onSendWhatsApp={
        canSendHere && windowOpen
          ? async (fileId) => ((await sendFile({ fileId })) ? null : "Não foi possível enviar. Veja o aviso na conversa.")
          : undefined
      }
    />
  );
  const record = (compact: boolean) => (
    <ContactRecord
      detail={detail}
      canEdit={caps.editContacts}
      canArchive={caps.archiveContacts}
      patch={patch}
      onArchived={onClose}
      draft={recordDraft}
      onDraft={setRecordDraft}
      compact={compact}
    />
  );
  const lgpd = caps.manageTeam ? <CrmLgpdBox contactId={detail.id} anonymizedAt={detail.anonymizedAt} onAnonymized={reload} /> : null;
  const notes = <ContactNotes detail={detail} note={note} onNote={setNote} onError={setSideError} onSaved={load} />;

  const chat = (
    <>
      <div
        ref={messagesRef}
        className="relative flex-1 overflow-y-auto bg-crm-sunken px-5 py-4 space-y-2.5"
        onDragOver={(e) => {
          if (!canSendHere || !windowOpen || !e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={(e) => {
          if (!canSendHere || !windowOpen) return;
          e.preventDefault();
          setDragging(false);
          void addFiles(Array.from(e.dataTransfer.files));
        }}
      >
        {dragging && (
          <div className="pointer-events-none sticky top-0 z-10 -mx-5 -mt-4 mb-2 flex h-24 items-center justify-center border-2 border-dashed border-crm-accent bg-crm-raised/90 text-[13px] font-semibold text-crm-accent">
            Solte aqui para enviar no WhatsApp
          </div>
        )}
        {detail.messages.length === 0 && outbox.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center gap-3 py-6">
            <Mascot name="legacyDoubt" decorative className="h-32 w-auto" />
            <p className="text-[12.5px] text-crm-dim max-w-xs">
              Nenhuma mensagem ainda. O primeiro contato precisa ser um modelo aprovado: use &quot;Enviar modelo&quot; abaixo.
            </p>
          </div>
        ) : (
          detail.messages.map((m) => (
            <MessageBubble
              key={m.id}
              message={m}
              contactName={detail.name}
              highlighted={highlightId === m.id}
              onJump={jumpTo}
              actions={
                canSendHere && windowOpen
                  ? {
                      onReply: (msg) => {
                        setReplyingTo(msg);
                        setShowTemplates(false);
                        composerRef.current?.focus();
                      },
                      onReact: (msg, emoji) => void react(msg, emoji),
                    }
                  : null
              }
              onNotAuto={caps.sendWhatsApp ? (msg) => void notAuto(msg) : null}
            />
          ))
        )}
        {outbox
          .filter((t) => !t.realId || !detail.messages.some((m) => m.id === t.realId))
          .map((t) => (
            <MessageBubble key={t.id} message={t} contactName={detail.name} highlighted={false} onJump={jumpTo} actions={null} onNotAuto={null} />
          ))}
      </div>
      {!replying ? (
        <div className="border-t border-crm-line px-5 py-2.5 space-y-2">
          {caps.sendWhatsApp && detail.phone && whatsappConfigured && (
            <CrmScheduledMessages
              contactId={detail.id}
              refreshKey={`${scheduledVersion}:${detail.messages.length}:${detail.messages.at(-1)?.status ?? ""}`}
              canCancel={caps.sendWhatsApp}
              onChanged={() => void load()}
            />
          )}
          <div role="note" aria-label="Responder" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-crm-line bg-crm-sunken px-3 py-2.5 text-[12.5px]">
            <span className="min-w-0 flex-1 basis-56 text-crm-dim">
              {followingTeam
                ? `Você está acompanhando${detail.attendantName ? ` o atendimento de ${detail.attendantName}` : " esta conversa"}: ela continua não lida para quem atende.${caps.sendWhatsApp ? " Para entrar na conversa, clique em Responder." : ""}`
                : caps.sendWhatsApp
                  ? "Aqui você acompanha a conversa. Para responder ao contato, use o Atendimento."
                  : "Aqui você acompanha a conversa. Seu perfil não envia mensagens."}
            </span>
            {caps.sendWhatsApp && onReplyInAtendimento && detail.phone && !detail.conversationHidden && (
              <button type="button" onClick={onReplyInAtendimento} className={CRM_BTN_PRIMARY}>
                {followingTeam ? "Responder" : "Responder no Atendimento"}
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="border-t border-crm-line px-5 py-2.5 space-y-2">
          {/* Asked to leave, then wrote again (not the "SAIR" itself): ask whoever answers whether to undo it. */}
          {detail.optedOutAt && detail.lastInboundAt && Date.parse(detail.lastInboundAt) - Date.parse(detail.optedOutAt) > 60_000 && caps.editContacts && (
            <div role="note" aria-label="Pediu para sair e escreveu de novo" className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border border-crm-amber/40 bg-crm-amber/10 px-3 py-2 text-[12.5px]">
              <span className="min-w-0 flex-1 basis-56">
                {detail.name.split(" ")[0]} tinha pedido para sair em {shortDate(detail.optedOutAt)} e escreveu de novo. Se voltou a querer contato, remova o descadastro.
              </span>
              <button type="button" onClick={() => void patch({ optedOut: false })} className={CRM_BTN_OUTLINE}>
                Remover descadastro
              </button>
            </div>
          )}
          {!caps.sendWhatsApp ? (
            <p className="text-[12px] text-crm-dim">Seu perfil acompanha as conversas, mas não envia mensagens pelo CRM.</p>
          ) : !detail.phone ? (
            <p className="text-[12px] text-crm-dim">
              Este contato não tem WhatsApp cadastrado. Adicione o número em <strong>{fromConversation ? "Dados do contato, no painel do contato" : "Detalhes e histórico"}</strong> para conversar por aqui.
            </p>
          ) : !whatsappConfigured ? (
            <p className="text-[12px] text-crm-dim">O WhatsApp ainda não está conectado — enviar mensagens começa quando o número for ligado ao CRM.</p>
          ) : null}
          {caps.sendWhatsApp && detail.phone && whatsappConfigured && (
            <>
              <CrmScheduledMessages
                contactId={detail.id}
                refreshKey={`${scheduledVersion}:${detail.messages.length}:${detail.messages.at(-1)?.status ?? ""}`}
                canCancel={caps.sendWhatsApp}
                onChanged={() => void load()}
              />
              {scheduleAt !== null && (
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-crm-line bg-crm-sunken px-3 py-2">
                  <label htmlFor="crm-schedule-at" className="text-[12px] font-medium text-crm-text">
                    Enviar em
                  </label>
                  <input
                    id="crm-schedule-at"
                    type="datetime-local"
                    value={scheduleAt}
                    onChange={(e) => setScheduleAt(e.target.value)}
                    aria-label="Data e hora do envio"
                    className={`${CRM_INPUT} w-auto max-w-full`}
                  />
                  <button type="button" onClick={() => setScheduleAt(null)} className="text-[12px] text-crm-dim hover:text-crm-text">
                    Não agendar
                  </button>
                  {windowOpen && !showTemplates && scheduleAt && detail.lastInboundAt && Date.parse(scheduleAt) > Date.parse(detail.lastInboundAt) + 86_400_000 && (
                    <p className="basis-full text-[11.5px] text-crm-amber">
                      A janela de 24h fecha em {dateTime(new Date(Date.parse(detail.lastInboundAt) + 86_400_000).toISOString())}: se o contato não
                      escrever de novo até lá, a mensagem livre não sai. Para depois disso, agende um modelo aprovado.
                    </p>
                  )}
                </div>
              )}
            </>
          )}
          {!caps.sendWhatsApp || !detail.phone || !whatsappConfigured ? null : windowOpen && !showTemplates ? (
            <form onSubmit={sendText} className="space-y-2">
              {replyingTo && <ReplyBar message={replyingTo} contactName={detail.name} onCancel={() => setReplyingTo(null)} />}
              {pendingFiles.length > 0 && <PendingFiles files={pendingFiles} onRemove={(i) => setPendingFiles((cur) => cur.filter((_, j) => j !== i))} />}
              {recording ? (
                <VoiceRecorder sending={sending} onClose={() => setRecording(false)} onSend={(audio) => sendFile({ voice: audio })} />
              ) : (
                <textarea
                  value={text}
                  onChange={(e) => {
                    setText(e.target.value);
                    if (e.target.value.trim() && scheduleAt === null) showTyping();
                  }}
                  onPaste={(e) => {
                    // A copied photo or print screen becomes an attachment, like WhatsApp Web. Text (even
                    // from Excel or Word, which also put a picture in the clipboard) is pasted as text.
                    const files = Array.from(e.clipboardData.files);
                    if (files.length === 0 || e.clipboardData.getData("text/plain").trim()) return;
                    e.preventDefault();
                    void addFiles(files);
                  }}
                  onKeyDown={(e) => {
                    // Enter sends, like WhatsApp Web; Shift+Enter breaks the line. Not while an
                    // accent / IME composition is open, and not on a phone or tablet without a
                    // mouse or touchpad (no Shift on a touch keyboard: its Enter keeps breaking
                    // the line, and the Enviar button sends). A notebook with a touch screen
                    // still has a touchpad, so Enter sends there.
                    if (e.key === "Escape" && replyingTo) {
                      setReplyingTo(null);
                      return;
                    }
                    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
                    if (!e.ctrlKey && !e.metaKey && !window.matchMedia("(any-pointer: fine)").matches) return;
                    e.preventDefault();
                    // Taking over someone else's conversation stays a click on "Assumir e responder" — Enter points at it.
                    if (attendedByOther) {
                      setTakeoverHint(true);
                      return;
                    }
                    if (!sending) void sendText();
                  }}
                  ref={composerRef}
                  rows={2}
                  placeholder={
                    pendingFiles.length > 0
                      ? "Legenda (opcional)"
                      : "Escreva a resposta (Enter envia · Shift+Enter quebra a linha)"
                  }
                  aria-label="Mensagem"
                  className={`${CRM_INPUT} resize-none overflow-y-auto`}
                />
              )}
              {attendedByOther && (
                <p className={`text-[11.5px] text-crm-amber ${takeoverHint ? "font-semibold" : ""}`} role={takeoverHint ? "alert" : undefined}>
                  {detail.attendantName} está atendendo esta conversa.{" "}
                  {blockedByOther
                    ? `Para responder, peça para ${detail.attendantName} transferir a conversa para você.`
                    : takeoverHint
                      ? "Para responder, clique em “Assumir e responder”: o Enter não assume a conversa de outra pessoa."
                      : "Ao enviar, você assume o atendimento (fica no histórico)."}
                </p>
              )}
              {!recording && (
                <div className="flex flex-wrap items-center gap-2">
                  <EmojiButton onPick={insertEmoji} disabled={sending} />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={sending}
                    aria-label="Anexar foto, vídeo ou documento"
                    title="Foto, vídeo (MP4) ou documento (PDF, Word, Excel, PowerPoint, TXT, CSV), até 4 MB cada. Também dá para colar (Ctrl+V) ou arrastar para a conversa."
                    className={CRM_BTN_OUTLINE}
                  >
                    📎
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept={CHAT_FILE_ACCEPT}
                    className="hidden"
                    aria-label="Escolher foto, vídeo ou documento"
                    onChange={(e) => {
                      const files = Array.from(e.target.files ?? []);
                      e.target.value = "";
                      void addFiles(files);
                    }}
                  />
                  <QuickReplies quickReplies={quickReplies} onPick={(b) => setText((t) => (t ? `${t}\n${b}` : b))} onChange={onQuickRepliesChange} />
                  <button
                    type="button"
                    onClick={() => setShowTemplates(true)}
                    className={CRM_BTN_OUTLINE}
                  >
                    Enviar modelo
                  </button>
                  {scheduleAt === null && !detail.optedOutAt && (
                    <button type="button" onClick={() => setScheduleAt(defaultScheduleValue())} className={CRM_BTN_OUTLINE}>
                      Agendar
                    </button>
                  )}
                  <span className="ml-auto flex items-center gap-2">
                    {scheduleAt === null && pendingFiles.length === 0 && !text.trim() && canRecordVoice() && (
                      <button
                        type="button"
                        onClick={() => {
                          setActionError(null);
                          setRecording(true);
                        }}
                        disabled={sending}
                        aria-label="Gravar áudio"
                        title="Gravar áudio (chega como mensagem de voz)"
                        className={CRM_BTN_OUTLINE}
                      >
                        🎤
                      </button>
                    )}
                    <button
                      type="submit"
                      disabled={sending || blockedByOther || (!text.trim() && pendingFiles.length === 0)}
                      className={CRM_BTN_PRIMARY}
                    >
                      {scheduleAt !== null ? (sending ? "Agendando..." : "Agendar envio") : sending ? "Enviando..." : attendedByOther ? "Assumir e responder" : "Enviar"}
                    </button>
                  </span>
                </div>
              )}
            </form>
          ) : (
            <div className="space-y-2">
              {!windowOpen && (
                <p className="text-[12px] font-medium text-crm-amber">
                  A janela de 24h está fechada: para falar com este contato, envie um modelo aprovado (cobrado por mensagem).
                </p>
              )}
              <TemplatePicker
                templatesConfigured={templatesConfigured}
                actionLabel={scheduleAt !== null ? "Agendar modelo" : "Enviar modelo"}
                onSend={async (t, params) => {
                  if (await send({ kind: "template", name: t.name, language: t.language, params })) setShowTemplates(false);
                }}
              />
              {scheduleAt === null && !detail.optedOutAt && (
                <button type="button" onClick={() => setScheduleAt(defaultScheduleValue())} className="text-[12px] text-crm-dim hover:text-crm-text">
                  Agendar o envio do modelo
                </button>
              )}
              {windowOpen && (
                <button type="button" onClick={() => setShowTemplates(false)} className="text-[12px] text-crm-dim hover:text-crm-text">
                  ← Voltar para mensagem livre
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </>
  );

  if (!fromConversation) {
    // Funnel, Contatos, Clientes…: the slide-over with tabs.
    return frame(
      <>
        <header className="px-5 pt-3 pb-2.5 border-b border-crm-line space-y-2.5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <span className="h-10 w-10 shrink-0 rounded-full bg-crm-navy text-white text-[13px] font-semibold flex items-center justify-center ring-2 ring-crm-silver/60">
                {initials(detail.name)}
              </span>
              <div className="min-w-0">
                <h2 className="text-[16px] font-semibold text-crm-text truncate">{detail.name}</h2>
                <p className="text-[12px] text-crm-dim truncate">{contactLine}</p>
                {infoChips(true) && <p className="mt-1 flex flex-wrap items-center gap-1">{infoChips(true)}</p>}
                {statusBadges && <p className="mt-1 flex flex-wrap gap-1.5">{statusBadges}</p>}
              </div>
            </div>
            {summaryButton}
            <button type="button" onClick={onClose} aria-label="Fechar painel" className="text-crm-dim hover:text-crm-text text-[20px] leading-none px-1">
              ×
            </button>
          </div>
          {transferBox}
          {endedBanner}
          {dealCard(false)}
          {dialogs}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <div className={`${CRM_SEGMENT_TRACK} w-fit`} role="tablist">
              {(["conversa", "negocio", "detalhes"] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  role="tab"
                  aria-selected={tab === t}
                  onClick={() => {
                    setNewDealFromChat(false);
                    setTab(t);
                  }}
                  className={crmSegment(tab === t)}
                >
                  {t === "conversa" ? "Conversa" : t === "negocio" ? "Negócio e tarefas" : "Detalhes e histórico"}
                </button>
              ))}
            </div>
            <div className="ml-auto flex flex-wrap items-center justify-end gap-2 text-[11.5px]">
              {windowChip}
              {nextTask ? (
                <button type="button" onClick={() => setTab("negocio")} className="text-crm-dim hover:text-crm-text text-left">
                  Próxima tarefa: <span className="text-crm-text">{nextTask.title}</span>{" "}
                  <span className={TASK_STATE_TONE[taskState(nextTask.dueAt, nextTask.allDay, now)]}>· {taskDueLabel(nextTask.dueAt, nextTask.allDay, now)}</span>
                </button>
              ) : null}
              <span className="text-crm-faint hidden 2xl:inline">Última interação: {detail.lastInteractionAt ? shortDate(detail.lastInteractionAt) : "nenhuma ainda"}</span>
            </div>
          </div>
        </header>

        {actionError && (
          <div className={`mx-5 mt-3 ${CRM_ALERT}`} role="alert">
            {actionError}
          </div>
        )}

        {tab === "negocio" ? (
          <CrmDealsTasksTab
            detail={detail}
            readOnly={!caps.editPipeline}
            team={caps.assignAnyOwner ? team : team.filter((m) => m.id === currentUserId)}
            currentUserId={currentUserId}
            selectedDealId={deal?.id ?? null}
            onSelectDeal={setDealPick}
            now={now}
            onOpenTask={onOpenTask}
            startNewDeal={newDealFromChat}
            canAuthorizeParallel={caps.assignAnyOwner}
            onOpenProposal={onOpenProposal}
            clients={onOpenClient && caps.viewClients ? { canCreate: caps.editClients, onOpen: onOpenClient } : undefined}
            onReload={async () => {
              await load();
              onChanged();
            }}
          />
        ) : tab === "conversa" && detail.conversationHidden ? (
          <section aria-label="Conversa" className="flex-1 flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
            <Mascot name="legacyDoubt" decorative className="h-24 w-auto" />
            <p className="text-[13px] text-crm-dim max-w-sm">
              A conversa de WhatsApp deste lead é de {detail.ownerName ?? "outra pessoa"} e fica fechada para você. Os dados, as oportunidades e o histórico comercial estão nas outras abas.
            </p>
          </section>
        ) : tab === "conversa" ? (
          <>
            <section aria-label="Atendimento" className="border-b border-crm-line px-5 py-1.5 text-[12px]">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                {attendanceText}
                {attendanceActions}
                {(() => {
                  const group = tagGroups.find((g) => g.id === "atendimento");
                  const mine = detail.tagIds.map((id) => tagById(id)).filter((t) => t && t.category === "atendimento");
                  const free = (group?.tags ?? []).filter((t) => !detail.tagIds.includes(t.id));
                  if (!group || (mine.length === 0 && !caps.editContacts)) return null;
                  return (
                    <span className="flex flex-wrap items-center gap-1.5" aria-label="Etiquetas de atendimento">
                      {mine.map((t) => (
                        <TagChip key={t!.id} tag={t!} small onRemove={caps.editContacts ? () => void attendanceTag("DELETE", t!.id) : undefined} />
                      ))}
                      {caps.editContacts && free.length > 0 && (
                        <select
                          value=""
                          onChange={(e) => e.target.value && void attendanceTag("POST", e.target.value)}
                          aria-label="Etiqueta de atendimento"
                          className="rounded-full border border-dashed border-crm-line bg-transparent px-2 py-0.5 text-[11px] text-crm-dim max-w-[8rem]"
                        >
                          <option value="">+ Etiqueta</option>
                          {free.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.label}
                            </option>
                          ))}
                        </select>
                      )}
                    </span>
                  );
                })()}
                <span className="ml-auto flex items-center gap-3">
                  {caps.editPipeline && !detail.endedAt && (
                    <button type="button" onClick={() => setEndOpen(true)} className={`${CRM_LINK_BTN} !text-[12px]`}>
                      Encerrar atendimento
                    </button>
                  )}
                  {onNewTask && caps.editPipeline && (
                    <button type="button" onClick={() => onNewTask({ contactId: detail.id, contactName: detail.name })} className={`${CRM_LINK_BTN} !text-[12px]`}>
                      + Tarefa
                    </button>
                  )}
                  {caps.editPipeline && (
                    <button
                      type="button"
                      onClick={() => {
                        setNewDealFromChat(true);
                        setTab("negocio");
                      }}
                      className={`${CRM_LINK_BTN} !text-[12px]`}
                    >
                      + Oportunidade
                    </button>
                  )}
                </span>
              </div>
            </section>
            {chat}
          </>
        ) : (
          <div className="flex-1 overflow-y-auto px-5 py-4 space-y-6">
            {files}
            <CrmTagsEditor links={detail.tagLinks} endpoint={`/api/crm/contacts/${detail.id}/tags/`} canEdit={caps.editContacts} onChanged={reload} />
            {record(false)}
            {lgpd}
            <ContactAdReferral referral={detail.adReferral} />
            {notes}
          </div>
        )}
      </>
    );
  }

  // Conversas: the chat takes the room; everything else about the contact —
  // atendimento, encerramento, etiquetas, funil, tarefas, dados, anexos e
  // histórico — is in the side panel, opened by the icon in the header (Vitor,
  // dez/2026). Beside the chat when there is room for both, over it otherwise.
  const sideId = `crm-side-${detail.id}`;
  const sideSection = "px-4 py-4 space-y-2.5";
  /** Arrow keys move between the tabs (the tablist pattern). */
  function onTabKey(e: React.KeyboardEvent<HTMLDivElement>) {
    const i = SIDE_TABS.findIndex((t) => t.id === sideTab);
    const next = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? SIDE_TABS.length - 1 : null;
    if (next === null) return;
    e.preventDefault();
    const t = SIDE_TABS[(next + SIDE_TABS.length) % SIDE_TABS.length];
    setSideTab(t.id);
    document.getElementById(`${sideId}-tab-${t.id}`)?.focus();
  }
  /** Who answers for this contact, always at the top of the side panel. */
  const people = (
    <dl aria-label="Responsáveis" className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-[12px]">
      <dt className="text-crm-faint">Responsável</dt>
      <dd className="font-medium min-w-0 truncate">{detail.ownerId === currentUserId ? "Você" : detail.ownerName ?? "Ninguém (na Fila)"}</dd>
      <dt className="text-crm-faint">Atendendo</dt>
      <dd className={`min-w-0 truncate ${attendedByOther ? "text-crm-amber font-medium" : "font-medium"}`}>
        {!detail.attendantId ? "Ninguém" : detail.attendantId === currentUserId ? "Você" : detail.attendantName}
        {detail.attendantSince ? <span className="font-normal text-crm-faint"> · desde {dateTime(detail.attendantSince)}</span> : null}
      </dd>
    </dl>
  );

  // The dialogs stay outside the @container: a size container is the containing block of fixed boxes.
  return frame(
    <>
      {dialogs}
      <div className="@container relative flex-1 min-h-0 flex">
        <div className="@container flex-1 min-w-0 flex flex-col">
          <header className="px-4 py-2.5 border-b border-crm-line flex items-center gap-2.5">
            <div className="flex items-center gap-3 min-w-0 flex-1">
              <span className="h-10 w-10 shrink-0 rounded-full bg-crm-navy text-white text-[13px] font-semibold flex items-center justify-center ring-2 ring-crm-silver/60">
                {initials(detail.name)}
              </span>
              <div className="min-w-0">
                <h2 className="text-[15px] font-semibold text-crm-text truncate">{detail.name}</h2>
                <p className="text-[12px] text-crm-dim truncate">{contactLine}</p>
              </div>
            </div>
            <span className="hidden @min-[34rem]:flex flex-wrap items-center justify-end gap-1.5 text-[11.5px]">
              {statusBadges}
              {windowChip}
            </span>
            <button
              type="button"
              onClick={() => toggleSide(!sideOpen)}
              aria-label="Painel do contato"
              aria-expanded={sideOpen}
              aria-controls={sideId}
              title="Painel do contato: atendimento, encerrar, etiquetas, funil, tarefas e dados"
              className={`shrink-0 h-9 w-9 rounded-full border flex items-center justify-center transition-colors ${
                sideOpen ? "bg-crm-ink text-crm-on-ink border-crm-ink" : "border-crm-line text-crm-dim hover:text-crm-text hover:border-crm-line-strong"
              }`}
            >
              <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="4" width="18" height="16" rx="2.5" />
                <path d="M15 4v16" />
                <path d="M17.5 8.5h1M17.5 11.5h1M17.5 14.5h1" />
              </svg>
            </button>
            <button type="button" onClick={onClose} aria-label="Fechar conversa" className="shrink-0 text-crm-dim hover:text-crm-text text-[20px] leading-none px-1">
              ×
            </button>
          </header>
          {(attendedByOther || !detail.attendantId) && !detail.conversationHidden && (
            <p className="px-4 py-1.5 border-b border-crm-line text-[12px] flex flex-wrap items-center gap-x-2">
              {attendanceText}
              {caps.sendWhatsApp &&
                (blockedByOther ? (
                  <span className="text-crm-dim">Para responder, peça para {detail.attendantName} transferir.</span>
                ) : replying ? (
                  <button type="button" disabled={busyAttendance} onClick={() => void attendance({ action: "assume" })} className={`${CRM_LINK_BTN} !text-[12px]`}>
                    Assumir
                  </button>
                ) : (
                  <button type="button" onClick={() => toggleSide(true, "geral")} className={`${CRM_LINK_BTN} !text-[12px]`}>
                    Assumir ou transferir
                  </button>
                ))}
            </p>
          )}
          {actionError && (
            <div className={`mx-4 mt-3 ${CRM_ALERT}`} role="alert">
              {actionError}
            </div>
          )}
          {detail.conversationHidden ? (
            <section aria-label="Conversa" className="flex-1 flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
              <Mascot name="legacyDoubt" decorative className="h-24 w-auto" />
              <p className="text-[13px] text-crm-dim max-w-sm">
                A conversa de WhatsApp deste lead é de {detail.ownerName ?? "outra pessoa"} e fica fechada para você. Os dados e o histórico comercial estão no painel do contato.
              </p>
            </section>
          ) : (
            chat
          )}
        </div>
        {sideOpen && (
          <>
            <div className="absolute inset-0 z-20 bg-black/25 @min-[46rem]:hidden" onClick={() => toggleSide(false)} aria-hidden="true" />
            <section
              id={sideId}
              aria-label="Painel do contato"
              className="absolute inset-y-0 right-0 z-30 w-full @min-[30rem]:max-w-[380px] flex flex-col bg-crm-raised border-l border-crm-line shadow-[var(--crm-shadow-lg)] @min-[46rem]:static @min-[46rem]:z-auto @min-[46rem]:w-[340px] @min-[46rem]:max-w-none @min-[46rem]:shrink-0 @min-[46rem]:shadow-none @min-[70rem]:w-[380px]"
            >
              <div className="flex items-center gap-2 px-4 pt-3 pb-2">
                <h2 className="flex-1 text-[14px] font-semibold">Painel do contato</h2>
                <button ref={sideCloseRef} type="button" onClick={() => toggleSide(false)} aria-label="Fechar painel do contato" className="text-crm-dim hover:text-crm-text text-[20px] leading-none px-1">
                  ×
                </button>
              </div>
              <div className="px-4 pb-3 space-y-2.5 border-b border-crm-line">
                <div className="flex items-start gap-3">
                  <span className="h-11 w-11 shrink-0 rounded-full bg-crm-navy text-white text-[14px] font-semibold flex items-center justify-center ring-2 ring-crm-silver/60">
                    {initials(detail.name)}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[15px] font-semibold break-words leading-snug">{detail.name}</p>
                    {detail.phone && <p className="text-[12.5px] text-crm-dim">{formatPhone(detail.phone)}</p>}
                    {detail.company && <p className="text-[12.5px] text-crm-dim truncate">{detail.company}</p>}
                  </div>
                  {summaryButton}
                </div>
                {people}
              </div>
              <div role="tablist" aria-label="Seções do painel" onKeyDown={onTabKey} className="flex px-2 border-b border-crm-line overflow-x-auto [scrollbar-width:none]">
                {SIDE_TABS.map((t) => (
                  <button
                    key={t.id}
                    id={`${sideId}-tab-${t.id}`}
                    type="button"
                    role="tab"
                    aria-selected={sideTab === t.id}
                    aria-controls={`${sideId}-panel`}
                    tabIndex={sideTab === t.id ? 0 : -1}
                    onClick={() => setSideTab(t.id)}
                    className={`flex-1 shrink-0 px-1 py-2 text-[11.5px] whitespace-nowrap border-b-2 -mb-px transition-colors ${
                      sideTab === t.id ? "border-crm-accent text-crm-text font-semibold" : "border-transparent text-crm-dim hover:text-crm-text"
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
              {panelError && (
                <div className={`mx-4 mt-3 ${CRM_ALERT}`} role="alert">
                  {panelError}
                </div>
              )}
              <div
                id={`${sideId}-panel`}
                role="tabpanel"
                aria-labelledby={`${sideId}-tab-${sideTab}`}
                className="flex-1 min-h-0 overflow-y-auto divide-y divide-crm-line"
              >
                {sideTab === "geral" && (
                  <>
                    <section aria-label="Atendimento" className={`${sideSection} text-[12px]`}>
                      <h3 className={CRM_LABEL}>Atendimento</h3>
                      <p>{attendanceText}</p>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">{attendanceActions}</div>
                      <p className="text-[11.5px]">{windowChip}</p>
                    </section>
                    <div className={`${sideSection} text-[12px]`}>
                      {detail.email && <p className="text-crm-dim break-all">{detail.email}</p>}
                      {(infoChips(false) || statusBadges) && (
                        <p className="flex flex-wrap items-center gap-1">
                          {infoChips(false)}
                          {statusBadges}
                        </p>
                      )}
                      <p className="text-[11.5px] text-crm-faint">Última interação: {detail.lastInteractionAt ? shortDate(detail.lastInteractionAt) : "nenhuma ainda"}</p>
                      {transferBox}
                    </div>
                    <section aria-label="Oportunidade no funil" className={sideSection}>
                      <h3 className={CRM_LABEL}>Oportunidade no funil</h3>
                      {dealCard(true)}
                    </section>
                  </>
                )}
                {sideTab === "etiquetas" && (
                  <div className={sideSection}>
                    <CrmTagsEditor links={detail.tagLinks} endpoint={`/api/crm/contacts/${detail.id}/tags/`} canEdit={caps.editContacts} onChanged={reload} firstGroup="atendimento" />
                  </div>
                )}
                {sideTab === "tarefas" && (
                  <div className={sideSection}>
                    <CrmDealsTasksTab
                      detail={detail}
                      readOnly={!caps.editPipeline}
                      team={caps.assignAnyOwner ? team : team.filter((m) => m.id === currentUserId)}
                      currentUserId={currentUserId}
                      selectedDealId={deal?.id ?? null}
                      onSelectDeal={setDealPick}
                      now={now}
                      onOpenTask={onOpenTask}
                      tasksOnly
                      bare
                      tasksAction={
                        onNewTask && caps.editPipeline ? (
                          <button
                            type="button"
                            onClick={() => onNewTask({ contactId: detail.id, contactName: detail.name })}
                            title="Formulário completo: descrição, prioridade, lembrete"
                            className={`${CRM_LINK_BTN} !text-[12px]`}
                          >
                            + Tarefa
                          </button>
                        ) : undefined
                      }
                      onReload={async () => {
                        await load();
                        onChanged();
                      }}
                    />
                  </div>
                )}
                {sideTab === "dados" && (
                  <>
                    <div className={`${sideSection} !space-y-6`}>{record(true)}</div>
                    <div className={sideSection}>{files}</div>
                    {lgpd && <div className={sideSection}>{lgpd}</div>}
                    {detail.adReferral && (
                      <div className={sideSection}>
                        <ContactAdReferral referral={detail.adReferral} />
                      </div>
                    )}
                  </>
                )}
                {sideTab === "encerrar" && (
                  <section aria-label="Encerramento" className={sideSection}>
                  <h3 className={CRM_LABEL}>Encerrar atendimento (tabulação)</h3>
                    {endedBanner ??
                      (caps.editPipeline ? (
                        <>
                          <p className="text-[12px] text-crm-dim">
                            Registra como terminou e tira o contato das listas até ele escrever de novo.
                          </p>
                          <button
                            type="button"
                            onClick={() => setEndOpen(true)}
                            className={`${CRM_BTN_OUTLINE} !text-[12.5px] !font-semibold !text-crm-text hover:!border-crm-red/40 hover:!text-crm-red`}
                          >
                            Encerrar atendimento
                          </button>
                        </>
                      ) : (
                        <p className="text-[12px] text-crm-dim">Seu perfil não encerra atendimentos.</p>
                      ))}
                  </section>
                )}
                {sideTab === "historico" && <div className={sideSection}>{notes}</div>}
              </div>
            </section>
          </>
        )}
      </div>
    </>
  );
}
