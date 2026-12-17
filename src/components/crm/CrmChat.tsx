"use client";

// The pieces of the conversation that work like WhatsApp Web: message
// bubbles (quotes, reactions, ticks, media, links and *bold* text), the voice
// recorder, the emoji panel and the files waiting to go out.

import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { CRM_QUICK_REACTIONS, type CrmMessage, type CrmQuotedMessage } from "@/lib/crm-types";
import { CRM_BTN_OUTLINE, CRM_BTN_PRIMARY, CRM_POPOVER } from "./crm-styles";
import { dateTime } from "./crm-format";

// ─── Files ───────────────────────────────────────────────────────────────────

/** What one request to the server carries (Vercel): the limit for anything sent from the CRM. */
export const MAX_SEND_BYTES = 4 * 1024 * 1024;
const IMAGE_EXT = ["jpg", "jpeg", "png", "webp", "gif", "bmp"];
const VIDEO_EXT = ["mp4", "m4v"];
const DOC_EXT = ["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "csv"];
/** What the clip, a paste and a drop accept. */
export const CHAT_FILE_ACCEPT = [...IMAGE_EXT, ...VIDEO_EXT, ...DOC_EXT].map((e) => `.${e}`).join(",");
export const MAX_FILES_AT_ONCE = 10;

const ext = (name: string) => name.toLowerCase().split(".").pop() ?? "";
export const isImageFile = (f: File) => IMAGE_EXT.includes(ext(f.name)) || /^image\//.test(f.type);

async function loadImage(f: File): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(f);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    // Decoded: the pixels stay in the element.
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

/**
 * Like WhatsApp: a photo goes out as a JPG of at most 2048 px on the longest
 * side (big photos from the phone, screenshots, WebP/GIF/BMP that WhatsApp
 * doesn't take as a photo). Small JPG/PNG go as they are.
 */
async function preparePhoto(f: File): Promise<File> {
  const kind = ext(f.name);
  const plain = (kind === "jpg" || kind === "jpeg" || kind === "png" || f.type === "image/png" || f.type === "image/jpeg") && f.size <= 1.5 * 1024 * 1024;
  const img = await loadImage(f);
  const longest = Math.max(img.naturalWidth, img.naturalHeight);
  if (plain && longest <= 2560) return f;
  const scale = Math.min(1, 2048 / longest);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return f;
  ctx.fillStyle = "#ffffff"; // a transparent PNG gets a white background, not a black one
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
  if (!blob) return f;
  const base = f.name.replace(/\.[^.]+$/, "") || "foto";
  return new File([blob], `${base}.jpg`, { type: "image/jpeg" });
}

/** A file picked, pasted or dropped, ready to go out — or why it can't. */
export async function prepareChatFile(f: File): Promise<{ file: File } | { error: string }> {
  const kind = ext(f.name);
  if (isImageFile(f)) {
    try {
      const ready = await preparePhoto(f.name.includes(".") ? f : new File([f], `imagem.${(f.type.split("/")[1] || "png").replace("jpeg", "jpg")}`, { type: f.type }));
      if (ready.size > MAX_SEND_BYTES) return { error: `“${f.name}” ficou grande demais mesmo reduzida (limite de 4 MB).` };
      return { file: ready };
    } catch {
      return { error: `Não foi possível abrir a imagem “${f.name}”. Envie em JPG ou PNG.` };
    }
  }
  if (kind === "mov") return { error: "O WhatsApp não aceita vídeo .MOV (do iPhone). Converta para MP4 e envie de novo." };
  if (VIDEO_EXT.includes(kind)) {
    if (f.size > MAX_SEND_BYTES) return { error: `O vídeo “${f.name}” passa de 4 MB, o limite do CRM (cerca de 30 segundos). Para um vídeo maior, envie o link.` };
    return { file: f };
  }
  if (DOC_EXT.includes(kind)) {
    if (f.size > MAX_SEND_BYTES) return { error: `“${f.name}” passa de 4 MB, o limite do CRM.` };
    return { file: f };
  }
  return { error: `O WhatsApp não aceita “${f.name}”. Envie foto (JPG, PNG), vídeo (MP4) ou documento (PDF, Word, Excel, PowerPoint, TXT, CSV).` };
}

const fileSize = (b: number) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1).replace(".", ",")} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

/** The files waiting to go out (the text box becomes their caption). */
export function PendingFiles({ files, onRemove }: { files: File[]; onRemove: (index: number) => void }) {
  return (
    <ul className="space-y-1" aria-label="Arquivos para enviar">
      {files.map((f, i) => (
        <li key={`${f.name}-${i}`} className="flex items-center gap-2 rounded-lg border border-crm-line bg-crm-sunken px-3 py-1.5 text-[12.5px]">
          <span aria-hidden="true">{isImageFile(f) ? "🖼" : VIDEO_EXT.includes(ext(f.name)) ? "🎥" : "📄"}</span>
          <span className="min-w-0 flex-1 truncate font-medium">{f.name}</span>
          <span className="shrink-0 text-crm-faint">{fileSize(f.size)}</span>
          <button type="button" onClick={() => onRemove(i)} aria-label={`Tirar ${f.name}`} className="shrink-0 text-crm-dim hover:text-crm-red">
            ✕
          </button>
        </li>
      ))}
    </ul>
  );
}

// ─── Text ────────────────────────────────────────────────────────────────────

const URL_RE = /(https?:\/\/[^\s<>"']+)/g;
// WhatsApp's formatting: *bold*, _italic_, ~strike~ — markers next to the words, not inside them.
const FORMAT_RE = /(?<![\p{L}\p{N}*_~])([*_~])(?!\s)([^\n]+?)(?<!\s)\1(?![\p{L}\p{N}*_~])/gu;

function formatted(text: string, keyBase: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(FORMAT_RE)) {
    if (m.index! > last) out.push(text.slice(last, m.index));
    const inner = m[2];
    const key = `${keyBase}-${m.index}`;
    out.push(m[1] === "*" ? <strong key={key}>{inner}</strong> : m[1] === "_" ? <em key={key}>{inner}</em> : <s key={key}>{inner}</s>);
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** The message text with its links clickable and WhatsApp's formatting. */
export function MessageText({ text }: { text: string }) {
  return (
    <>
      {text.split(URL_RE).map((part, i) => {
        if (!/^https?:\/\//.test(part)) return <Fragment key={i}>{formatted(part, String(i))}</Fragment>;
        // A sentence's final punctuation isn't part of the link.
        const url = part.replace(/[.,;:!?)\]]+$/, "");
        return (
          <Fragment key={i}>
            <a href={url} target="_blank" rel="noopener noreferrer" className="underline break-all">
              {url}
            </a>
            {part.slice(url.length)}
          </Fragment>
        );
      })}
    </>
  );
}

const KIND_LABEL: Record<string, string> = {
  image: "📷 Foto",
  video: "🎥 Vídeo",
  audio: "🎤 Áudio",
  document: "📄 Documento",
  sticker: "Figurinha",
  location: "📍 Localização",
};

/** One line about a message, for a quote: its text, or what it is. */
export function messageSnippet(m: { type: string; body: string | null; fileName: string | null; templateName: string | null }): string {
  const label = KIND_LABEL[m.type];
  if (m.body) return label && m.type !== "location" ? `${label.split(" ")[0]} ${m.body}` : m.body;
  if (m.fileName) return `📄 ${m.fileName}`;
  if (m.templateName) return `Modelo: ${m.templateName}`;
  return label ?? "Mensagem";
}

function Quote({
  quote,
  contactName,
  onJump,
  out,
}: {
  quote: CrmQuotedMessage;
  contactName: string;
  onJump?: (id: string) => void;
  out: boolean;
}) {
  const who = quote.missing ? null : quote.direction === "out" ? "Você (equipe)" : contactName;
  const text = quote.missing ? "Mensagem anterior, que não está no CRM" : messageSnippet(quote);
  const body = (
    <>
      {who && <span className="block text-[11px] font-semibold opacity-90">{who}</span>}
      <span className="block truncate text-[12px] opacity-80">{text}</span>
    </>
  );
  const cls = `mb-1.5 block w-full rounded-lg border-l-4 px-2.5 py-1.5 text-left ${
    out ? "border-white/60 bg-white/10" : "border-crm-accent bg-crm-sunken"
  }`;
  return !quote.missing && onJump ? (
    <button
      type="button"
      onClick={() => onJump(quote.id)}
      className={`${cls} hover:opacity-90`}
      title="Ir para a mensagem"
      aria-label={`Ir para a mensagem citada${who ? ` de ${who}` : ""}: ${text}`}
    >
      {body}
    </button>
  ) : (
    <div className={cls}>{body}</div>
  );
}

// ─── Media ───────────────────────────────────────────────────────────────────

const SPEEDS = [1, 1.5, 2];

/** An audio with WhatsApp's speed button (1×, 1,5×, 2×). */
function VoicePlayer({ src }: { src: string }) {
  const ref = useRef<HTMLAudioElement | null>(null);
  const [speed, setSpeed] = useState(1);
  return (
    <div className="mb-1 flex items-center gap-2">
      <audio ref={ref} controls preload="metadata" src={src} className="h-10 max-w-full min-w-0 flex-1" />
      <button
        type="button"
        onClick={() => {
          const next = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];
          setSpeed(next);
          if (ref.current) ref.current.playbackRate = next;
        }}
        aria-label={`Velocidade do áudio: ${String(speed).replace(".", ",")}×`}
        className="shrink-0 rounded-full bg-black/15 px-2 py-0.5 text-[11px] font-semibold"
      >
        {String(speed).replace(".", ",")}×
      </button>
    </div>
  );
}

const TICKS: Record<string, { mark: string; label: string; blue: boolean }> = {
  sent: { mark: "✓", label: "Enviada", blue: false },
  delivered: { mark: "✓✓", label: "Entregue", blue: false },
  read: { mark: "✓✓", label: "Lida", blue: true },
  played: { mark: "✓✓", label: "Ouvida", blue: true },
};

/**
 * The ticks sit outside the faded time text (an ancestor's opacity can't be
 * undone by a child), so the blue "Lida" shows at full strength, bigger and
 * with the word next to it.
 */
function Ticks({ status }: { status: string }) {
  if (status === "failed") return <span className="font-semibold opacity-80"> · Falhou</span>;
  // Shown on Enter, before WhatsApp confirms it (the clock, like WhatsApp's).
  if (status === "pending")
    return (
      <span title="Enviando" className="ml-1.5 inline-flex items-center opacity-70">
        <svg viewBox="0 0 16 16" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
          <circle cx="8" cy="8" r="6.2" />
          <path d="M8 4.6V8l2.2 1.4" />
        </svg>
        <span className="sr-only">Enviando</span>
      </span>
    );
  const t = TICKS[status];
  if (!t) return null;
  return (
    <span title={t.label} className={`ml-1.5 inline-flex items-center gap-1 font-bold ${t.blue ? "text-[#53bdeb]" : "opacity-60"}`}>
      <span aria-hidden="true" className="text-[13px] leading-none tracking-[-0.2em]">{t.mark}</span>
      {t.blue ? <span className="text-[10.5px] font-semibold">{t.label}</span> : <span className="sr-only">{t.label}</span>}
    </span>
  );
}

// ─── Bubble ──────────────────────────────────────────────────────────────────

export type BubbleActions = {
  onReply: (m: CrmMessage) => void;
  onReact: (m: CrmMessage, emoji: string) => void;
};

function ReactionPicker({
  current,
  onPick,
  onClose,
  below,
}: {
  current: string | null;
  onPick: (emoji: string) => void;
  onClose: () => void;
  /** Opens under the button (a message at the top of the conversation has no room above it). */
  below: boolean;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    function away(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    }
    function esc(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [onClose]);
  return (
    <div ref={ref} role="menu" aria-label="Reagir" className={`absolute z-20 flex items-center gap-0.5 p-1 ${below ? "top-full mt-1" : "bottom-full mb-1"} ${CRM_POPOVER}`}>
      {CRM_QUICK_REACTIONS.map((e) => (
        <button
          key={e}
          type="button"
          role="menuitem"
          onClick={() => onPick(current === e ? "" : e)}
          aria-label={current === e ? `Tirar a reação ${e}` : `Reagir com ${e}`}
          className={`rounded-full px-1.5 py-1 text-[18px] leading-none hover:bg-crm-hover ${current === e ? "bg-crm-hover" : ""}`}
        >
          {e}
        </button>
      ))}
      {current && !CRM_QUICK_REACTIONS.includes(current as (typeof CRM_QUICK_REACTIONS)[number]) && (
        <button type="button" role="menuitem" onClick={() => onPick("")} className="px-2 text-[11.5px] text-crm-dim hover:text-crm-red">
          Tirar {current}
        </button>
      )}
    </div>
  );
}

export function MessageBubble({
  message,
  contactName,
  actions,
  onNotAuto,
  highlighted,
  onJump,
}: {
  message: CrmMessage;
  contactName: string;
  /** Answer / react — only while the 24h window is open and the profile sends messages. */
  actions: BubbleActions | null;
  /** Resposta automática (v41): "É de uma pessoa" — counts it as the contact's answer. */
  onNotAuto?: ((m: CrmMessage) => void) | null;
  highlighted?: boolean;
  onJump?: (id: string) => void;
}) {
  const out = message.direction === "out";
  const [picking, setPicking] = useState<false | "above" | "below">(false);
  const [copied, setCopied] = useState(false);
  // A file the team sent is shown from its copy in Anexos (Meta drops it after 30 days).
  const mediaUrl = message.fileId
    ? `/api/crm/files/${encodeURIComponent(message.fileId)}/`
    : message.mediaId
      ? `/api/crm/media/${encodeURIComponent(message.mediaId)}/`
      : null;
  const canAct = Boolean(actions && message.waActionable);
  return (
    <div id={`msg-${message.id}`} className={`group flex ${out ? "justify-end" : "justify-start"}`}>
      <div className={`relative flex max-w-[85%] flex-col ${out ? "items-end" : "items-start"}`}>
        <div
          className={`max-w-full min-w-0 rounded-2xl border px-3.5 py-2 transition-shadow ${
            out
              ? "bg-crm-bubble-out text-crm-bubble-out-text border-transparent rounded-br-md"
              : "bg-crm-bubble-in text-crm-text border-crm-line rounded-bl-md shadow-[var(--crm-shadow)]"
          } ${highlighted ? "ring-2 ring-crm-accent ring-offset-2 ring-offset-crm-sunken" : ""}`}
        >
          {message.forwarded && <p className="mb-1 text-[11px] italic opacity-60">↪ Encaminhada</p>}
          {message.autoReply && (
            <p className="mb-1 text-[11px] opacity-70" title="Chegou segundos depois do nosso modelo ou tem texto de mensagem automática (saudação, ausência, robô). Não conta como resposta, não entra no Atendimento.">
              <span className="italic">🤖 Resposta automática do WhatsApp dele</span>
              {onNotAuto && (
                <>
                  {" · "}
                  <button type="button" onClick={() => onNotAuto(message)} className="underline font-medium hover:opacity-100">
                    É de uma pessoa
                  </button>
                </>
              )}
            </p>
          )}
          {message.templateName && (
            <p className="text-[10.5px] tracking-[0.06em] uppercase opacity-60 mb-1">
              {/* Which template went (a Teste A/B sends two in the same campaign). */}
              {message.campaignName ? `Campanha · ${message.campaignName} · modelo ${message.templateName}` : `Modelo · ${message.templateName}`}
            </p>
          )}
          {message.replyTo && <Quote quote={message.replyTo} contactName={contactName} onJump={onJump} out={out} />}
          {mediaUrl && (message.type === "image" || message.type === "sticker" || message.type === "template") && (
            <a href={mediaUrl} target="_blank" rel="noreferrer" className="block mb-1" title="Abrir a imagem">
              {/* eslint-disable-next-line @next/next/no-img-element -- streamed from the authenticated media proxy, not a static asset */}
              <img
                src={mediaUrl}
                alt={out ? `Imagem enviada${message.fileName ? `: ${message.fileName}` : ""}` : message.type === "sticker" ? "Figurinha" : "Imagem enviada pelo contato"}
                className={message.type === "sticker" ? "h-28 w-28 object-contain" : "max-h-64 rounded-lg"}
              />
            </a>
          )}
          {mediaUrl && message.type === "audio" && <VoicePlayer src={mediaUrl} />}
          {mediaUrl && message.type === "video" && <video controls preload="metadata" src={mediaUrl} className="max-h-64 rounded-lg mb-1" />}
          {mediaUrl && !["image", "sticker", "audio", "video", "template"].includes(message.type) && (
            <a href={mediaUrl} target="_blank" rel="noreferrer" className="block text-[12.5px] underline mb-1 break-all">
              {message.fileName ? `📄 ${message.fileName}` : "Abrir arquivo"}
            </a>
          )}
          {!mediaUrl && message.type === "audio" && <p className="text-[12.5px] opacity-70">🎤 Áudio</p>}
          {message.body && (
            <p className="text-[13px] whitespace-pre-wrap break-words">
              <MessageText text={message.body} />
            </p>
          )}
          <p className="mt-1 flex items-center justify-end text-[10.5px]">
            <span className="opacity-60">
              {dateTime(message.createdAt)}
              {out && message.sentByName ? ` · ${message.sentByName}` : ""}
            </span>
            {out && message.status ? <Ticks status={message.status} /> : null}
          </p>
          {message.error && <p className={`mt-0.5 text-[11px] font-medium ${out ? "text-red-400" : "text-crm-red"}`}>{message.error}</p>}
        </div>
        {(message.reactionIn || message.reactionOut) && (
          <div className={`-mt-1.5 flex gap-1 ${out ? "pr-2" : "pl-2"}`}>
            {message.reactionIn && (
              <span title={`Reação de ${contactName}`} className="rounded-full border border-crm-line bg-crm-raised px-1.5 text-[13px] leading-5 shadow-sm">
                {message.reactionIn}
              </span>
            )}
            {message.reactionOut &&
              (canAct ? (
                <button
                  type="button"
                  onClick={() => actions!.onReact(message, "")}
                  title="Sua reação (da equipe). Clique para tirar."
                  aria-label={`Tirar a reação ${message.reactionOut}`}
                  className="rounded-full border border-crm-accent/40 bg-crm-raised px-1.5 text-[13px] leading-5 shadow-sm"
                >
                  {message.reactionOut}
                </button>
              ) : (
                <span title="Reação da equipe" className="rounded-full border border-crm-accent/40 bg-crm-raised px-1.5 text-[13px] leading-5 shadow-sm">
                  {message.reactionOut}
                </span>
              ))}
          </div>
        )}
        {(canAct || message.body) && (
          <div
            className={`flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-70 max-sm:mt-0.5 sm:absolute sm:top-1 ${
              out ? "sm:right-full sm:mr-1" : "sm:left-full sm:ml-1"
            } ${picking ? "opacity-100" : ""}`}
          >
            {canAct && (
              <>
                <button
                  type="button"
                  onClick={() => actions!.onReply(message)}
                  aria-label="Responder esta mensagem"
                  title="Responder"
                  className="rounded-full px-1.5 py-0.5 text-[14px] text-crm-dim hover:bg-crm-hover hover:text-crm-text"
                >
                  ↩
                </button>
                <div className="relative">
                  <button
                    type="button"
                    onClick={(e) => {
                      if (picking) return setPicking(false);
                      // Room above it inside the conversation? Else the bar opens below.
                      const box = e.currentTarget.closest(".overflow-y-auto")?.getBoundingClientRect();
                      const top = e.currentTarget.getBoundingClientRect().top;
                      setPicking(box && top - box.top < 64 ? "below" : "above");
                    }}
                    aria-label="Reagir a esta mensagem"
                    aria-expanded={Boolean(picking)}
                    title="Reagir"
                    className="rounded-full px-1.5 py-0.5 text-[14px] text-crm-dim hover:bg-crm-hover hover:text-crm-text"
                  >
                    ☺
                  </button>
                  {picking && (
                    <div className={out ? "absolute right-0 top-0" : "absolute left-0 top-0"}>
                      <ReactionPicker
                        below={picking === "below"}
                        current={message.reactionOut}
                        onClose={() => setPicking(false)}
                        onPick={(emoji) => {
                          setPicking(false);
                          actions!.onReact(message, emoji);
                        }}
                      />
                    </div>
                  )}
                </div>
              </>
            )}
            {message.body && (
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(message.body ?? "");
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  } catch {
                    /* clipboard blocked: nothing to do */
                  }
                }}
                aria-label="Copiar o texto"
                title={copied ? "Copiado" : "Copiar"}
                className="rounded-full px-1.5 py-0.5 text-[12px] text-crm-dim hover:bg-crm-hover hover:text-crm-text"
              >
                {copied ? "✓" : "⧉"}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** "Respondendo a…" above the text box. */
export function ReplyBar({ message, contactName, onCancel }: { message: CrmMessage; contactName: string; onCancel: () => void }) {
  return (
    <div className="flex items-center gap-2 rounded-lg border-l-4 border-crm-accent bg-crm-sunken px-3 py-1.5" aria-label="Respondendo a uma mensagem">
      <div className="min-w-0 flex-1">
        <p className="text-[11px] font-semibold text-crm-accent">Respondendo a {message.direction === "out" ? "você (equipe)" : contactName}</p>
        <p className="truncate text-[12px] text-crm-dim">{messageSnippet(message)}</p>
      </div>
      <button type="button" onClick={onCancel} aria-label="Não responder a esta mensagem" className="shrink-0 text-crm-dim hover:text-crm-red">
        ✕
      </button>
    </div>
  );
}

// ─── Emojis ──────────────────────────────────────────────────────────────────

const EMOJI_GROUPS: { label: string; emojis: string[] }[] = [
  {
    label: "Rostos",
    emojis: "😀 😃 😄 😁 😆 😅 😂 🤣 😊 🙂 😉 😍 🥰 😘 😎 🤩 🥳 🤗 🤔 🤨 😐 😶 🙄 😏 😬 😌 😴 😮 😯 😲 😳 🥺 😢 😭 😤 😡 🤯 😱 🤝 🙏".split(" "),
  },
  {
    label: "Gestos",
    emojis: "👍 👎 👌 ✌️ 🤞 🤙 👏 🙌 👋 💪 👉 👈 👆 👇 ☝️ ✋ 🤚 🫶 ❤️ 🧡 💛 💚 💙 💜 🖤 🤍 💔 💯 ✨ 🔥 ⭐ 🎉 🎊 🏆 🥇".split(" "),
  },
  {
    label: "Negócios",
    emojis: "✅ ☑️ ✔️ ❌ ⚠️ ❗ ❓ 📌 📍 📅 🗓️ ⏰ ⏳ 📞 📱 💻 📧 📩 📄 📊 📈 📉 💰 💵 💳 🧾 🛒 🎯 🚀 💡 🔑 🏠 🏢 🚗 ☕".split(" "),
  },
];

/** Inserts emojis where the cursor is in the text box. */
export function EmojiButton({ onPick, disabled }: { onPick: (emoji: string) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    function away(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    function esc(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button type="button" onClick={() => setOpen((v) => !v)} disabled={disabled} aria-expanded={open} aria-label="Emojis" title="Emojis" className={CRM_BTN_OUTLINE}>
        🙂
      </button>
      {open && (
        <div className={`absolute bottom-full left-0 z-20 mb-2 w-80 max-w-[85vw] p-2 ${CRM_POPOVER}`} role="dialog" aria-label="Escolher emoji">
          <div className="max-h-60 overflow-y-auto space-y-2">
            {EMOJI_GROUPS.map((g) => (
              <div key={g.label}>
                <p className="px-1 pb-1 text-[10.5px] font-medium uppercase tracking-[0.08em] text-crm-faint">{g.label}</p>
                <div className="grid grid-cols-9 gap-0.5">
                  {g.emojis.map((e) => (
                    <button key={e} type="button" onClick={() => onPick(e)} aria-label={e} className="rounded-md py-1 text-[19px] leading-none hover:bg-crm-hover">
                      {e}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
          <p className="px-1 pt-2 text-[10.5px] text-crm-faint">No Windows, a tecla ⊞ + . abre todos os emojis.</p>
        </div>
      )}
    </div>
  );
}

// ─── Voice ───────────────────────────────────────────────────────────────────

/**
 * The longest voice message: well under the 4 MB a request carries (24 kbps
 * Opus, clear for a voice). Up to ~2.5 min stays under the 512 KB WhatsApp
 * shows with the voice player; a longer one still arrives, with a download button.
 */
const MAX_RECORDING_MS = 10 * 60_000;
const RECORDING_TYPES = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"];

const clock = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

export function canRecordVoice(): boolean {
  return typeof window !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia) && typeof MediaRecorder !== "undefined";
}

/**
 * Records a voice message, like WhatsApp Web's microphone: recording with
 * the time running, then Enviar (or Ouvir antes / Descartar). Recorded in
 * mono Opus, which the server turns into a WhatsApp voice message.
 */
export function VoiceRecorder({ onSend, onClose, sending }: { onSend: (audio: Blob) => Promise<boolean>; onClose: () => void; sending: boolean }) {
  const [state, setState] = useState<"starting" | "recording" | "review" | "error">("starting");
  const [error, setError] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [review, setReview] = useState<{ blob: Blob; url: string } | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const cleanup = useRef<() => void>(() => {});
  /** What to do once the recorder hands over its last piece: send it, or keep it for listening. */
  const afterStop = useRef<"send" | "review" | "discard">("discard");
  const onSendRef = useRef(onSend);
  useEffect(() => {
    onSendRef.current = onSend;
  });

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    (async () => {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
      } catch (err) {
        if (cancelled) return;
        const denied = err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "SecurityError");
        setError(
          denied
            ? "O navegador não deixou o CRM usar o microfone. Clique no cadeado ao lado do endereço do site, permita o microfone e tente de novo."
            : "Nenhum microfone encontrado. Confira se ele está ligado e tente de novo."
        );
        setState("error");
        return;
      }
      if (cancelled) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      // Always mono: WhatsApp only takes voice messages in mono.
      const ctx = new AudioContext();
      // Safari starts it paused when it isn't created right on the click: it would record silence.
      await ctx.resume().catch(() => {});
      if (cancelled) {
        stream.getTracks().forEach((t) => t.stop());
        void ctx.close().catch(() => {});
        return;
      }
      const source = ctx.createMediaStreamSource(stream);
      const mono = ctx.createMediaStreamDestination();
      mono.channelCount = 1;
      mono.channelCountMode = "explicit";
      mono.channelInterpretation = "speakers";
      source.connect(mono);
      const mimeType = RECORDING_TYPES.find((t) => MediaRecorder.isTypeSupported(t));
      const rec = new MediaRecorder(mono.stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 24_000 });
      recorder.current = rec;
      chunks.current = [];
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.current.push(e.data);
      };
      rec.onstop = () => {
        cleanup.current();
        const blob = new Blob(chunks.current, { type: rec.mimeType || mimeType || "audio/webm" });
        const next = afterStop.current;
        if (next === "send") void onSendRef.current(blob).then((ok) => (ok ? onClose() : setReview({ blob, url: URL.createObjectURL(blob) })));
        if (next === "review") setReview({ blob, url: URL.createObjectURL(blob) });
        if (next !== "discard") setState("review");
      };
      cleanup.current = () => {
        if (timer) clearInterval(timer);
        stream.getTracks().forEach((t) => t.stop());
        void ctx.close().catch(() => {});
      };
      const started = Date.now();
      rec.start(1000);
      setState("recording");
      timer = setInterval(() => {
        const ms = Date.now() - started;
        setElapsed(ms);
        if (ms >= MAX_RECORDING_MS && rec.state === "recording") {
          afterStop.current = "review";
          rec.stop();
        }
      }, 250);
    })();
    return () => {
      cancelled = true;
      afterStop.current = "discard";
      if (recorder.current && recorder.current.state !== "inactive") recorder.current.stop();
      cleanup.current();
    };
    // Starts once, when the recorder opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => () => {
    if (review) URL.revokeObjectURL(review.url);
  }, [review]);

  function stop(next: "send" | "review") {
    afterStop.current = next;
    if (recorder.current && recorder.current.state !== "inactive") recorder.current.stop();
  }

  return (
    <div className="space-y-2 rounded-lg border border-crm-line bg-crm-sunken px-3 py-2" aria-label="Gravar áudio">
      {state === "error" ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="flex-1 text-[12px] text-crm-red">
            {error}
          </p>
          <button type="button" onClick={onClose} className={CRM_BTN_OUTLINE}>
            Fechar
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={onClose} disabled={sending} aria-label="Descartar o áudio" title="Descartar" className={CRM_BTN_OUTLINE}>
            🗑
          </button>
          {state === "review" && review ? (
            <audio controls src={review.url} className="h-10 min-w-0 flex-1" aria-label="Ouvir o áudio gravado" />
          ) : (
            <p className="flex flex-1 items-center gap-2 text-[13px] font-medium text-crm-text" role="status">
              <span className={`inline-block h-2.5 w-2.5 rounded-full bg-crm-red ${state === "recording" ? "animate-pulse" : "opacity-40"}`} aria-hidden="true" />
              {state === "starting" ? "Ligando o microfone..." : state === "review" ? (sending ? "Enviando o áudio..." : "Preparando...") : `Gravando ${clock(elapsed)}`}
            </p>
          )}
          {state === "recording" && (
            <button type="button" onClick={() => stop("review")} className={CRM_BTN_OUTLINE}>
              Parar e ouvir
            </button>
          )}
          <button
            type="button"
            disabled={sending || state === "starting" || (state === "review" && !review)}
            onClick={async () => {
              if (state === "recording") return stop("send");
              if (review && (await onSend(review.blob))) onClose();
            }}
            className={CRM_BTN_PRIMARY}
          >
            {sending ? "Enviando..." : "Enviar áudio"}
          </button>
        </div>
      )}
    </div>
  );
}
