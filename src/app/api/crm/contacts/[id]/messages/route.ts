import { NextRequest, NextResponse } from "next/server";
import { crmActorFromRequest, crmErrorResponse } from "@/lib/crm-auth";
import { CrmInputError, actionableMessage, getContactForSending, recordOutbound } from "@/lib/crm";
import { serviceWindowRemainingMs } from "@/lib/crm-types";
import { requireCap, requireContact } from "@/lib/crm-access";
import { sendTemplate, sendText } from "@/lib/whatsapp";
import { claimForSending } from "@/lib/crm-conversations";

export const runtime = "nodejs";

/** `takeover: true` = answer a conversation someone else is attending (assumes it). `replyTo` = the CRM id of the message it answers (quoted on WhatsApp). */
type SendBody =
  | { kind: "text"; body?: unknown; takeover?: unknown; replyTo?: unknown }
  | { kind: "template"; name?: unknown; language?: unknown; params?: unknown; takeover?: unknown };

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = await crmActorFromRequest(req);
  if (actor instanceof NextResponse) return actor;
  const { id } = await params;
  const body = (await req.json().catch(() => null)) as SendBody | null;
  if (!body) return NextResponse.json({ error: "Requisição inválida." }, { status: 400 });

  try {
    requireCap(actor, "sendWhatsApp");
    // Both lookups at once (Enter should feel instant); who may see it decides first.
    const [access, found] = await Promise.allSettled([requireContact(actor, id), getContactForSending(id)]);
    if (access.status === "rejected") throw access.reason;
    if (found.status === "rejected") throw found.reason;
    const contact = found.value;
    if (!contact) return NextResponse.json({ error: "Contato não encontrado." }, { status: 404 });
    // Atendimento: answering takes a free conversation; someone else's needs an explicit takeover (409 otherwise).
    // Already this person's: nothing to claim (saves a transaction on every message).
    const claim = () => (contact.attendantId === actor.userId ? Promise.resolve() : claimForSending(actor, id, body.takeover === true));

    if (body.kind === "text") {
      const text = typeof body.body === "string" ? body.body.trim() : "";
      if (!text) throw new CrmInputError("A mensagem está vazia.");
      if (text.length > 4096) throw new CrmInputError("Mensagem longa demais (máximo de 4.096 caracteres).");
      // Checked here too, not only in the UI: WhatsApp would reject it
      // anyway, but with a less clear error.
      if (serviceWindowRemainingMs(contact.lastInboundAt) === 0) {
        throw new CrmInputError("A janela de 24h está fechada — para falar com este contato, envie um modelo aprovado.");
      }
      const replyTo = typeof body.replyTo === "string" && body.replyTo ? body.replyTo : null;
      const quoted = replyTo ? await actionableMessage(id, replyTo) : null;
      if (replyTo && !quoted) throw new CrmInputError("Essa mensagem não pode mais ser respondida pelo WhatsApp (mais de 30 dias ou não entregue).");
      await claim();
      const waMessageId = await sendText(contact.phone, text, { replyTo: quoted?.waMessageId ?? null });
      const messageId = await recordOutbound(id, { waMessageId, type: "text", body: text, templateName: null, replyToWaId: quoted?.waMessageId ?? null }, actor);
      return NextResponse.json({ ok: true, id: messageId });
    }

    if (body.kind === "template") {
      const name = typeof body.name === "string" ? body.name : "";
      const language = typeof body.language === "string" ? body.language : "";
      if (!name || !language) throw new CrmInputError("Escolha um modelo.");
      const values = Array.isArray(body.params) ? body.params.map((p) => String(p ?? "").trim()) : [];
      if (values.some((v) => !v)) throw new CrmInputError("Preencha todos os campos do modelo.");
      await claim();
      const waMessageId = await sendTemplate(contact.phone, name, language, values);
      const messageId = await recordOutbound(id, { waMessageId, type: "template", body: values.length ? values.join(" · ") : null, templateName: name }, actor);
      return NextResponse.json({ ok: true, id: messageId });
    }

    return NextResponse.json({ error: "Tipo de mensagem inválido." }, { status: 400 });
  } catch (err) {
    return crmErrorResponse(err, "api/crm/contacts/[id]/messages POST");
  }
}
