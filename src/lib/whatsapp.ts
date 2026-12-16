// Server-only client for the WhatsApp Business Platform (Cloud API). Never
// import this from a "use client" component — it reads WHATSAPP_ACCESS_TOKEN
// and WHATSAPP_APP_SECRET, which must never reach the browser.
//
// Same "one long-lived credential, no login flow inside the app" model as
// the Meta Ads integration: a System User token from the Business Manager.
//
// Setup guide: docs/whatsapp-crm-setup.md

import { createHmac, timingSafeEqual } from "crypto";
import type { CrmAdReferral, CrmTemplate } from "./crm-types";
import { isOptOutButtonText } from "./crm-campaign-rules";

// Overridable without a code change — Meta retires each Graph API version
// about two years after release.
const DEFAULT_GRAPH_VERSION = "v23.0";

export class WhatsAppApiError extends Error {
  /** Graph error code when Meta answered with one (e.g. 131048 = spam rate limit). */
  code: number | null;
  constructor(message: string, code: number | null = null) {
    super(message);
    this.name = "WhatsAppApiError";
    this.code = code;
  }
}

// Meta throttling the number: stop and retry later instead of burning the rest of the list.
const RATE_LIMIT_CODES = new Set([4, 80007, 130429, 131048, 131056]);

export function isRateLimited(err: unknown): boolean {
  return err instanceof WhatsAppApiError && err.code !== null && RATE_LIMIT_CODES.has(err.code);
}

export class WhatsAppConfigError extends WhatsAppApiError {
  constructor(missing: string[]) {
    super(`Missing required env var(s): ${missing.join(", ")}`);
    this.name = "WhatsAppConfigError";
  }
}

const REQUIRED_VARS = ["WHATSAPP_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID"] as const;

export function isWhatsAppConfigured(): boolean {
  return REQUIRED_VARS.every((name) => Boolean(process.env[name]));
}

function getConfig() {
  const missing = REQUIRED_VARS.filter((name) => !process.env[name]);
  if (missing.length > 0) throw new WhatsAppConfigError(missing);
  return {
    token: process.env.WHATSAPP_ACCESS_TOKEN!,
    phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID!,
    businessAccountId: process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || null,
    version: process.env.WHATSAPP_GRAPH_VERSION || DEFAULT_GRAPH_VERSION,
    // Automated tests only (tests/run.sh): points at a fake Graph server.
    // Ignored on Vercel, so the token can never be sent anywhere but Meta.
    baseUrl: (!process.env.VERCEL && process.env.WHATSAPP_GRAPH_BASE_URL) || "https://graph.facebook.com",
  };
}

const META_TIMEOUT_MS = 20_000;

/** fetch() to Meta with a timeout; a network failure (DNS, reset, timeout) becomes a WhatsAppApiError so the route answers 502 with a readable reason instead of a bare 500. */
async function reachMeta(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(META_TIMEOUT_MS) });
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    throw new WhatsAppApiError(
      timedOut ? "O WhatsApp demorou demais para responder. Tente de novo em instantes." : "Não foi possível falar com o WhatsApp agora. Tente de novo em instantes."
    );
  }
}

type GraphErrorBody = { error?: { message?: string; code?: number; error_data?: { details?: string } } };

async function graph<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const config = getConfig();
  const res = await reachMeta(`${config.baseUrl}/${config.version}/${path}`, {
    method: init.method ?? "GET",
    headers: {
      Authorization: `Bearer ${config.token}`,
      ...(init.body ? { "Content-Type": "application/json" } : {}),
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
    cache: "no-store",
  });
  const body = (await res.json().catch(() => null)) as (T & GraphErrorBody) | null;
  if (!res.ok || !body) {
    const err = body?.error;
    // error_data.details carries the actionable part, e.g. "Message failed
    // to send because more than 24 hours have passed since the customer
    // last replied to this number."
    throw new WhatsAppApiError(`WhatsApp ${res.status}: ${err?.error_data?.details ?? err?.message ?? "erro desconhecido"}`, err?.code ?? null);
  }
  return body;
}

type SendResponse = { messages?: { id?: string }[] };

function sentId(res: SendResponse): string {
  const id = res.messages?.[0]?.id;
  if (!id) throw new WhatsAppApiError("WhatsApp não devolveu o id da mensagem enviada.");
  return id;
}

/** `replyTo`: the WhatsApp id of the message this one answers — WhatsApp shows it quoted above, like a reply in the app. */
export async function sendText(to: string, body: string, opts: { replyTo?: string | null } = {}): Promise<string> {
  const { phoneNumberId } = getConfig();
  const res = await graph<SendResponse>(`${phoneNumberId}/messages`, {
    method: "POST",
    body: {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      ...(opts.replyTo ? { context: { message_id: opts.replyTo } } : {}),
      type: "text",
      text: { preview_url: false, body },
    },
  });
  return sentId(res);
}

export type MediaKind = "image" | "video" | "document" | "audio";

/**
 * Sends media already uploaded with uploadMedia: a photo or video (optional
 * caption), a document (its file name, optional caption) or an audio —
 * `voice: true` makes it a voice message (Ogg/Opus, mono), shown with the
 * voice-message player and transcription like one recorded in the app.
 */
export async function sendMedia(
  to: string,
  kind: MediaKind,
  mediaId: string,
  opts: { caption?: string | null; filename?: string | null; voice?: boolean; replyTo?: string | null } = {}
): Promise<string> {
  const { phoneNumberId } = getConfig();
  const media: Record<string, string | boolean> = { id: mediaId };
  if (opts.caption && kind !== "audio") media.caption = opts.caption;
  if (kind === "document" && opts.filename) media.filename = opts.filename;
  if (kind === "audio" && opts.voice) media.voice = true;
  const res = await graph<SendResponse>(`${phoneNumberId}/messages`, {
    method: "POST",
    body: {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      ...(opts.replyTo ? { context: { message_id: opts.replyTo } } : {}),
      type: kind,
      [kind]: media,
    },
  });
  return sentId(res);
}

/** Puts an emoji on a message of the conversation (either side); an empty emoji takes the reaction off. */
export async function sendReaction(to: string, waMessageId: string, emoji: string): Promise<string> {
  const { phoneNumberId } = getConfig();
  const res = await graph<SendResponse>(`${phoneNumberId}/messages`, {
    method: "POST",
    body: { messaging_product: "whatsapp", recipient_type: "individual", to, type: "reaction", reaction: { message_id: waMessageId, emoji } },
  });
  return sentId(res);
}

/**
 * Blue ticks on the contact's phone: marks this inbound message (and the
 * ones before it) as read. With `typing`, WhatsApp also shows "digitando…"
 * to the contact, until the answer goes out or for 25 seconds.
 */
export async function markRead(waMessageId: string, opts: { typing?: boolean } = {}): Promise<void> {
  const { phoneNumberId } = getConfig();
  await graph<{ success?: boolean }>(`${phoneNumberId}/messages`, {
    method: "POST",
    body: {
      messaging_product: "whatsapp",
      status: "read",
      message_id: waMessageId,
      ...(opts.typing ? { typing_indicator: { type: "text" } } : {}),
    },
  });
}

/**
 * Sends an approved template. A template with an image on top needs the
 * image in every send — a public https link Meta fetches (`headerImageUrl`)
 * or an image already uploaded to Meta (`headerImageId`); without it Meta
 * rejects the message.
 */
export async function sendTemplate(
  to: string,
  name: string,
  language: string,
  bodyParams: string[],
  opts: { headerImageUrl?: string; headerImageId?: string } = {}
): Promise<string> {
  const { phoneNumberId } = getConfig();
  const components: unknown[] = [];
  if (opts.headerImageId) components.push({ type: "header", parameters: [{ type: "image", image: { id: opts.headerImageId } }] });
  else if (opts.headerImageUrl) components.push({ type: "header", parameters: [{ type: "image", image: { link: opts.headerImageUrl } }] });
  if (bodyParams.length > 0) components.push({ type: "body", parameters: bodyParams.map((text) => ({ type: "text", text })) });
  const res = await graph<SendResponse>(`${phoneNumberId}/messages`, {
    method: "POST",
    body: {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type: "template",
      template: { name, language: { code: language }, ...(components.length > 0 ? { components } : {}) },
    },
  });
  return sentId(res);
}

/**
 * Uploads a file to Meta and returns its media id (Meta keeps it 30 days):
 * the images prepared for each contact (campaigns) and the photos, videos,
 * documents and voice messages the team sends in Conversas.
 */
export async function uploadMedia(bytes: Buffer, mime: string, filename: string): Promise<string> {
  const config = getConfig();
  const form = new FormData();
  form.append("messaging_product", "whatsapp");
  form.append("type", mime);
  form.append("file", new Blob([new Uint8Array(bytes)], { type: mime }), filename);
  const res = await reachMeta(`${config.baseUrl}/${config.version}/${config.phoneNumberId}/media`, {
    method: "POST",
    headers: { Authorization: `Bearer ${config.token}` },
    body: form,
    cache: "no-store",
  });
  const body = (await res.json().catch(() => null)) as ({ id?: string } & GraphErrorBody) | null;
  if (!res.ok || !body?.id) {
    const err = body?.error;
    throw new WhatsAppApiError(`WhatsApp ${res.status}: ${err?.error_data?.details ?? err?.message ?? "não foi possível enviar o arquivo"}`, err?.code ?? null);
  }
  return body.id;
}

type TemplateNode = {
  name?: string;
  language?: string;
  status?: string;
  category?: string;
  components?: { type?: string; text?: string; format?: string; buttons?: { type?: string; text?: string }[] }[];
};

/**
 * What sits on top of the template: nothing or a fixed text (nothing to
 * fill), an image (the CRM must send one each time), or something the CRM
 * can't fill yet (video, document, location, a text with a variable).
 */
export function templateHeaderKind(components: TemplateNode["components"]): CrmTemplate["header"] {
  const h = components?.find((c) => c.type === "HEADER");
  if (!h) return "none";
  const format = (h.format ?? "TEXT").toUpperCase();
  if (format === "TEXT") return /\{\{\d+\}\}/.test(h.text ?? "") ? "other" : "text";
  return format === "IMAGE" ? "image" : "other";
}

/** Whether one of the quick-reply buttons unsubscribes ("Não quero receber", "Não quero", "Sair"…), the way the webhook understands a tap on it. */
export function templateHasOptOutButton(components: TemplateNode["components"]): boolean {
  return (components ?? [])
    .filter((c) => c.type === "BUTTONS")
    .flatMap((c) => c.buttons ?? [])
    .some((b) => (b.type ?? "").toUpperCase() === "QUICK_REPLY" && isOptOutButtonText(b.text));
}

/** Approved templates only — a pending or rejected one can't be sent anyway. Empty when the business account id isn't configured. */
export async function listApprovedTemplates(): Promise<CrmTemplate[]> {
  const { businessAccountId } = getConfig();
  if (!businessAccountId) return [];
  const res = await graph<{ data?: TemplateNode[] }>(
    `${businessAccountId}/message_templates?fields=name,language,status,category,components&limit=200`
  );
  return (res.data ?? [])
    .filter((t) => t.status === "APPROVED" && t.name && t.language)
    .map((t) => {
      const bodyText = t.components?.find((c) => c.type === "BODY")?.text ?? null;
      const placeholders = new Set(bodyText?.match(/\{\{\d+\}\}/g) ?? []);
      return {
        name: t.name!,
        language: t.language!,
        category: t.category ?? "",
        bodyText,
        bodyParamCount: placeholders.size,
        header: templateHeaderKind(t.components),
        optOutButton: templateHasOptOutButton(t.components),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Downloads an inbound image/audio/document. WhatsApp's media URL needs the same bearer token, so the browser can never fetch it directly — the CRM proxies it. */
export async function fetchMedia(mediaId: string): Promise<{ body: ArrayBuffer; mime: string }> {
  const { token } = getConfig();
  const meta = await graph<{ url?: string; mime_type?: string }>(mediaId);
  if (!meta.url) throw new WhatsAppApiError("Mídia não encontrada no WhatsApp.");
  const res = await reachMeta(meta.url, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
  if (!res.ok) throw new WhatsAppApiError(`Falha ao baixar a mídia do WhatsApp (${res.status}).`);
  return { body: await res.arrayBuffer(), mime: meta.mime_type ?? res.headers.get("content-type") ?? "application/octet-stream" };
}

/**
 * Meta signs every webhook POST with the app secret (X-Hub-Signature-256:
 * "sha256=<hex hmac of the raw body>"). Without the secret configured every
 * delivery is rejected — an unsigned endpoint would let anyone inject fake
 * conversations into the CRM.
 */
export function verifyWebhookSignature(rawBody: string, signatureHeader: string | null): boolean {
  const secret = process.env.WHATSAPP_APP_SECRET;
  if (!secret || !signatureHeader?.startsWith("sha256=")) return false;
  const expected = Buffer.from(createHmac("sha256", secret).update(rawBody).digest("hex"));
  const received = Buffer.from(signatureHeader.slice("sha256=".length));
  return expected.length === received.length && timingSafeEqual(expected, received);
}

export type InboundMessage = {
  waMessageId: string;
  from: string;
  profileName: string | null;
  timestamp: Date;
  type: string;
  body: string | null;
  mediaId: string | null;
  mediaMime: string | null;
  /** The message the contact answered (quoted), when they used "Responder". */
  replyTo: string | null;
  /** Forwarded from another chat ("Encaminhada"). */
  forwarded: boolean;
  referral: CrmAdReferral | null;
};

/** The contact put (emoji) or took off (null) a reaction on one of the conversation's messages. */
export type InboundReaction = { from: string; waMessageId: string; emoji: string | null };

export type StatusUpdate = { waMessageId: string; status: string; error: string | null; code?: number | null };

type WebhookMessage = {
  id?: string;
  from?: string;
  timestamp?: string;
  type?: string;
  text?: { body?: string };
  image?: { id?: string; mime_type?: string; caption?: string };
  audio?: { id?: string; mime_type?: string };
  video?: { id?: string; mime_type?: string; caption?: string };
  document?: { id?: string; mime_type?: string; caption?: string; filename?: string };
  sticker?: { id?: string; mime_type?: string };
  button?: { text?: string };
  interactive?: { button_reply?: { title?: string }; list_reply?: { title?: string } };
  location?: { latitude?: number; longitude?: number; name?: string; address?: string };
  contacts?: { name?: { formatted_name?: string; first_name?: string }; phones?: { phone?: string; wa_id?: string }[] }[];
  reaction?: { message_id?: string; emoji?: string };
  context?: { id?: string; from?: string; forwarded?: boolean; frequently_forwarded?: boolean };
  referral?: { source_url?: string; source_id?: string; source_type?: string; headline?: string; body?: string; ctwa_clid?: string };
};

type WebhookPayload = {
  entry?: {
    changes?: {
      field?: string;
      value?: {
        metadata?: { phone_number_id?: string };
        contacts?: { wa_id?: string; profile?: { name?: string } }[];
        messages?: WebhookMessage[];
        statuses?: { id?: string; status?: string; errors?: { code?: number; title?: string; message?: string; error_data?: { details?: string } }[] }[];
      };
    }[];
  }[];
};

function locationText(l: NonNullable<WebhookMessage["location"]>): string {
  const place = [l.name, l.address].filter(Boolean).join(" · ");
  const map = typeof l.latitude === "number" && typeof l.longitude === "number" ? `https://maps.google.com/?q=${l.latitude},${l.longitude}` : null;
  return [`Localização${place ? `: ${place}` : ""}`, map].filter(Boolean).join("\n");
}

function contactsText(list: NonNullable<WebhookMessage["contacts"]>): string {
  const lines = list.map((c) => {
    const name = c.name?.formatted_name ?? c.name?.first_name ?? "Contato";
    const phones = (c.phones ?? []).map((p) => p.phone ?? p.wa_id).filter(Boolean);
    return phones.length ? `${name}: ${phones.join(", ")}` : name;
  });
  return `Contato compartilhado\n${lines.join("\n")}`;
}

function messageContent(m: WebhookMessage): { body: string | null; mediaId: string | null; mediaMime: string | null } {
  const media = m.image ?? m.audio ?? m.video ?? m.document ?? m.sticker;
  const caption = m.image?.caption ?? m.video?.caption ?? m.document?.caption ?? m.document?.filename ?? null;
  const body =
    m.text?.body ??
    m.button?.text ??
    m.interactive?.button_reply?.title ??
    m.interactive?.list_reply?.title ??
    (m.location ? locationText(m.location) : null) ??
    (m.contacts?.length ? contactsText(m.contacts) : null) ??
    (m.type === "unsupported" ? "Mensagem que o WhatsApp não entrega para o CRM (por exemplo, enquete ou visualização única)." : null) ??
    caption;
  return { body, mediaId: media?.id ?? null, mediaMime: media?.mime_type ?? null };
}

/**
 * The messages and statuses of a webhook delivery. A change addressed to
 * another phone number than ours (`ownPhoneNumberId`) is skipped and counted
 * in `ignored`: Meta's "Teste" button in the app dashboard sends a sample
 * with its own fake number, which must not become a contact.
 */
export function parseWebhook(
  payload: unknown,
  ownPhoneNumberId?: string | null,
): { messages: InboundMessage[]; statuses: StatusUpdate[]; reactions: InboundReaction[]; ignored: number } {
  const messages: InboundMessage[] = [];
  const statuses: StatusUpdate[] = [];
  const reactions: InboundReaction[] = [];
  let ignored = 0;
  for (const entry of (payload as WebhookPayload)?.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value;
      if (!value) continue;
      const to = value.metadata?.phone_number_id;
      if (ownPhoneNumberId && to && to !== ownPhoneNumberId) {
        ignored += (value.messages?.length ?? 0) + (value.statuses?.length ?? 0);
        continue;
      }
      const names = new Map((value.contacts ?? []).map((c) => [c.wa_id ?? "", c.profile?.name ?? null]));
      for (const m of value.messages ?? []) {
        if (!m.id || !m.from) continue;
        // A reaction isn't a message of its own: it goes on the message it reacts to (no emoji = taken off).
        if (m.type === "reaction") {
          if (m.reaction?.message_id) reactions.push({ from: m.from, waMessageId: m.reaction.message_id, emoji: m.reaction.emoji || null });
          continue;
        }
        const r = m.referral;
        messages.push({
          waMessageId: m.id,
          from: m.from,
          profileName: names.get(m.from) ?? null,
          timestamp: m.timestamp ? new Date(Number(m.timestamp) * 1000) : new Date(),
          type: m.type ?? "other",
          ...messageContent(m),
          replyTo: m.context?.id ?? null,
          forwarded: Boolean(m.context?.forwarded || m.context?.frequently_forwarded),
          referral: r
            ? {
                sourceId: r.source_id ?? null,
                sourceType: r.source_type ?? null,
                sourceUrl: r.source_url ?? null,
                headline: r.headline ?? null,
                body: r.body ?? null,
                ctwaClid: r.ctwa_clid ?? null,
              }
            : null,
        });
      }
      for (const s of value.statuses ?? []) {
        if (!s.id || !s.status) continue;
        const e = s.errors?.[0];
        statuses.push({ waMessageId: s.id, status: s.status, error: e ? e.error_data?.details ?? e.message ?? e.title ?? "erro" : null, code: e?.code ?? null });
      }
    }
  }
  return { messages, statuses, reactions, ignored };
}
