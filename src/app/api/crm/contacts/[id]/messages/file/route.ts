import { NextRequest, NextResponse } from "next/server";
import { writeAudit } from "@/lib/audit-log";
import { crmActorFromRequest, crmErrorResponse } from "@/lib/crm-auth";
import { CrmInputError, actionableMessage, getContactForSending, recordOutbound } from "@/lib/crm";
import { CrmNotFoundError } from "@/lib/crm-core";
import { serviceWindowRemainingMs } from "@/lib/crm-types";
import { requireCap, requireContact } from "@/lib/crm-access";
import { MAX_FILE_BYTES, attachFile, cleanFileName, detectType, fileOwner, readFile, whatsappKind } from "@/lib/crm-files";
import { WhatsAppApiError, sendMedia, uploadMedia, type MediaKind } from "@/lib/whatsapp";
import { claimForSending } from "@/lib/crm-conversations";
import { VoiceFormatError, voiceFromRecording } from "@/lib/audio-ogg";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_CAPTION = 1024;
const TOO_BIG = "Arquivo grande demais: o limite é 4 MB.";
const NOT_ACCEPTED =
  "O WhatsApp não aceita este tipo de arquivo. Envie foto (JPG, PNG), vídeo (MP4) ou documento (PDF, Word, Excel, PowerPoint, TXT, CSV).";

function isMp4(b: Buffer) {
  return b.length > 12 && b.subarray(4, 8).toString("latin1") === "ftyp";
}

type Outgoing = {
  kind: MediaKind;
  bytes: Buffer;
  uploadMime: string;
  name: string;
  voice: boolean;
  /** Kept in the contact's Anexos once sent (photos and documents). */
  keepInAnexos: boolean;
  existingFileId: string | null;
  durationMs?: number;
};

/**
 * Sends media on WhatsApp, only while the 24h window is open, like a free
 * message — up to 4 MB (what one request to the server can carry):
 *  - multipart `file`: a photo (JPG/PNG) or document (PDF, Office, TXT, CSV),
 *    kept afterwards in the contact's Anexos; or a video (MP4);
 *  - multipart `voice`: a voice message recorded in the CRM (WebM or Ogg
 *    with Opus, as browsers record it), sent as a WhatsApp voice message;
 *  - JSON `{ fileId }`: a file already in the contact's Anexos.
 * Optional: `caption` (not on voice), `replyTo` (the CRM id of the message
 * it answers) and `takeover`.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = await crmActorFromRequest(req);
  if (actor instanceof NextResponse) return actor;
  const { id } = await params;
  try {
    await requireContact(actor, id);
    requireCap(actor, "sendWhatsApp");

    let out: Outgoing;
    let caption = "";
    let takeover = false;
    let replyTo = "";

    if ((req.headers.get("content-type") ?? "").startsWith("multipart/form-data")) {
      const length = Number(req.headers.get("content-length") ?? 0);
      if (length > MAX_FILE_BYTES + 64 * 1024) throw new CrmInputError(TOO_BIG);
      const form = await req.formData().catch(() => null);
      if (!form) throw new CrmInputError("Escolha o arquivo.");
      const c = form.get("caption");
      caption = typeof c === "string" ? c.trim() : "";
      takeover = form.get("takeover") === "true";
      const r = form.get("replyTo");
      replyTo = typeof r === "string" ? r : "";
      const voice = form.get("voice");
      const file = form.get("file");
      const picked = voice && typeof voice !== "string" ? voice : file && typeof file !== "string" ? file : null;
      if (!picked) throw new CrmInputError("Escolha o arquivo.");
      if (picked.size === 0) throw new CrmInputError(voice ? "A gravação está vazia." : "O arquivo está vazio.");
      if (picked.size > MAX_FILE_BYTES) throw new CrmInputError(voice ? "Áudio longo demais: grave até uns 10 minutos." : TOO_BIG);
      const bytes = Buffer.from(await picked.arrayBuffer());

      if (picked === voice) {
        let rec;
        try {
          rec = voiceFromRecording(bytes);
        } catch (err) {
          if (err instanceof VoiceFormatError) throw new CrmInputError(err.message);
          throw err;
        }
        if (rec) {
          if (rec.channels !== 1) throw new CrmInputError("A gravação saiu em estéreo; o WhatsApp só aceita voz em mono. Grave de novo.");
          if (rec.durationMs < 500) throw new CrmInputError("Áudio curto demais.");
          out = { kind: "audio", bytes: rec.ogg, uploadMime: "audio/ogg", name: "voz.ogg", voice: true, keepInAnexos: false, existingFileId: null, durationMs: rec.durationMs };
        } else if (isMp4(bytes)) {
          // Older Safari records AAC in MP4: WhatsApp takes it as an audio file (not with the voice-message look).
          out = { kind: "audio", bytes, uploadMime: "audio/mp4", name: "audio.m4a", voice: false, keepInAnexos: false, existingFileId: null };
        } else {
          throw new CrmInputError("A gravação não veio em um formato que o WhatsApp aceite. Tente pelo Chrome ou pelo Edge.");
        }
        caption = "";
      } else {
        const name = cleanFileName(picked.name);
        const ext = name.toLowerCase().split(".").pop() ?? "";
        if (ext === "mp4" || ext === "m4v") {
          if (!isMp4(bytes)) throw new CrmInputError(`O conteúdo do arquivo não confere com a extensão .${ext}.`);
          out = { kind: "video", bytes, uploadMime: "video/mp4", name, voice: false, keepInAnexos: false, existingFileId: null };
        } else if (ext === "mov") {
          throw new CrmInputError("O WhatsApp não aceita vídeo .MOV (do iPhone). Converta para MP4 e envie de novo.");
        } else {
          const how = whatsappKind(detectType(name, bytes));
          if (!how) throw new CrmInputError(NOT_ACCEPTED);
          out = { kind: how.kind, bytes, uploadMime: how.uploadMime, name, voice: false, keepInAnexos: true, existingFileId: null };
        }
      }
    } else {
      const body = (await req.json().catch(() => null)) as { fileId?: unknown; caption?: unknown; takeover?: unknown; replyTo?: unknown } | null;
      const fileId = typeof body?.fileId === "string" ? body.fileId : "";
      if (!fileId) throw new CrmInputError("Escolha o arquivo.");
      // Only a file of this same contact's Anexos.
      const owner = await fileOwner(fileId);
      if (!owner || owner.contactId !== id) throw new CrmNotFoundError("Arquivo não encontrado.");
      const f = await readFile(fileId);
      if (!f) throw new CrmNotFoundError("Arquivo não encontrado.");
      const how = whatsappKind(f.mime);
      if (!how) throw new CrmInputError(NOT_ACCEPTED);
      out = { kind: how.kind, bytes: f.bytes, uploadMime: how.uploadMime, name: f.name, voice: false, keepInAnexos: true, existingFileId: fileId };
      caption = typeof body?.caption === "string" ? body.caption.trim() : "";
      takeover = body?.takeover === true;
      replyTo = typeof body?.replyTo === "string" ? body.replyTo : "";
    }

    if (caption.length > MAX_CAPTION) throw new CrmInputError("Legenda longa demais (máximo de 1.024 caracteres).");
    const quoted = replyTo ? await actionableMessage(id, replyTo) : null;
    if (replyTo && !quoted) throw new CrmInputError("Essa mensagem não pode mais ser respondida pelo WhatsApp (mais de 30 dias ou não entregue).");

    const contact = await getContactForSending(id);
    if (!contact) throw new CrmNotFoundError("Contato não encontrado.");
    if (serviceWindowRemainingMs(contact.lastInboundAt) === 0) {
      throw new CrmInputError("A janela de 24h está fechada: arquivos e áudios só podem ser enviados enquanto a conversa está aberta. Envie um modelo aprovado.");
    }
    // Atendimento: the same rule as a text answer.
    await claimForSending(actor, id, takeover);

    const mediaId = await uploadMedia(out.bytes, out.uploadMime, out.name);
    const opts = { caption: caption || null, filename: out.name, voice: out.voice, replyTo: quoted?.waMessageId ?? null };
    let waMessageId: string;
    try {
      waMessageId = await sendMedia(contact.phone, out.kind, mediaId, opts);
    } catch (err) {
      // A Graph version that doesn't know `voice` yet refuses the parameter (code 100): the same
      // audio still goes, as an audio file instead of with the voice-message look.
      if (!(out.voice && err instanceof WhatsAppApiError && err.code === 100)) throw err;
      console.warn("[api/crm/contacts/[id]/messages/file] WhatsApp recusou voice=true; enviando como áudio comum", err.message);
      waMessageId = await sendMedia(contact.phone, out.kind, mediaId, { ...opts, voice: false });
    }

    // It went out: keep the copy in Anexos (a file already there isn't duplicated).
    let fileId = out.existingFileId;
    if (out.keepInAnexos && !fileId) {
      try {
        fileId = (await attachFile({ contactId: id }, { name: out.name, bytes: out.bytes }, actor)).id;
      } catch (err) {
        console.error("[api/crm/contacts/[id]/messages/file] sent, but the copy in Anexos failed", err);
      }
    }
    await recordOutbound(
      id,
      {
        waMessageId,
        type: out.kind,
        body: caption || null,
        templateName: null,
        mediaId,
        mediaMime: out.uploadMime,
        fileId,
        fileName: out.kind === "audio" ? null : out.name,
        replyToWaId: quoted?.waMessageId ?? null,
      },
      actor
    );
    await writeAudit({
      actorUserId: actor.userId,
      actorLabel: actor.userName,
      actorKind: "admin",
      action: "crm.whatsapp_file_send",
      targetType: "crm_contact",
      targetId: id,
      targetLabel: out.voice ? "Mensagem de voz" : out.name,
      metadata: { kind: out.voice ? "voz" : out.kind, bytes: out.bytes.length, fromAnexos: Boolean(out.existingFileId), durationMs: out.durationMs ?? null },
    });
    return NextResponse.json({ ok: true, fileId });
  } catch (err) {
    return crmErrorResponse(err, "api/crm/contacts/[id]/messages/file POST");
  }
}
