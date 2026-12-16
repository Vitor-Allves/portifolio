import { NextRequest, NextResponse } from "next/server";
import { crmActorFromRequest, crmErrorResponse } from "@/lib/crm-auth";
import { CrmInputError, actionableMessage, getContactForSending, setReactionOut } from "@/lib/crm";
import { CrmNotFoundError } from "@/lib/crm-core";
import { isSingleEmoji, serviceWindowRemainingMs } from "@/lib/crm-types";
import { requireCap, requireContact } from "@/lib/crm-access";
import { sendReaction } from "@/lib/whatsapp";
import { claimForSending } from "@/lib/crm-conversations";

export const runtime = "nodejs";

/**
 * Reacts to a message of the conversation with an emoji, like WhatsApp's
 * long-press (`emoji: ""` takes the reaction off). Same rules as a text
 * answer: the 24h window open, and the conversation's attendance.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = await crmActorFromRequest(req);
  if (actor instanceof NextResponse) return actor;
  const { id } = await params;
  const body = (await req.json().catch(() => null)) as { messageId?: unknown; emoji?: unknown; takeover?: unknown } | null;
  try {
    await requireContact(actor, id);
    requireCap(actor, "sendWhatsApp");
    const messageId = typeof body?.messageId === "string" ? body.messageId : "";
    const emoji = typeof body?.emoji === "string" ? body.emoji.trim() : "";
    if (!messageId) throw new CrmInputError("Escolha a mensagem.");
    if (emoji && !isSingleEmoji(emoji)) throw new CrmInputError("Escolha um emoji.");
    const target = await actionableMessage(id, messageId);
    if (!target) throw new CrmInputError("Essa mensagem não aceita mais reação pelo WhatsApp (mais de 30 dias ou não entregue).");
    const contact = await getContactForSending(id);
    if (!contact) throw new CrmNotFoundError("Contato não encontrado.");
    if (serviceWindowRemainingMs(contact.lastInboundAt) === 0) {
      throw new CrmInputError("A janela de 24h está fechada: reações só podem ser enviadas enquanto a conversa está aberta.");
    }
    await claimForSending(actor, id, body?.takeover === true);
    await sendReaction(contact.phone, target.waMessageId, emoji);
    await setReactionOut(messageId, emoji || null);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return crmErrorResponse(err, "api/crm/contacts/[id]/messages/react POST");
  }
}
