import { NextRequest, NextResponse } from "next/server";
import { crmActorFromRequest, crmErrorResponse } from "@/lib/crm-auth";
import { getContactDetail, markRead, updateContact } from "@/lib/crm";
import { pendingTransferFor } from "@/lib/crm-transfers";
import { canSeeConversation, requireCap, requireContact, requireOwnerChange } from "@/lib/crm-access";

// Fields of the old contact-level funnel API that now drive the opportunity.
const PIPELINE_FIELDS = ["stage", "nextAction", "nextActionAt"];

export const runtime = "nodejs";

// Opening a contact's panel = reading its conversation, so this also clears
// the unread counter (the panel polls this same route while open). Someone
// who may see the lead but not its conversation (someone else's lead, for a
// Comercial) gets everything else, without the messages — and doesn't clear
// the counter. ?peek=1 (the Central, which only follows the conversation)
// doesn't clear it either: it stays unread for whoever answers.
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = await crmActorFromRequest(req);
  if (actor instanceof NextResponse) return actor;
  const { id } = await params;
  try {
    const { ownerId } = await requireContact(actor, id, "view");
    const conversation = canSeeConversation(actor, ownerId);
    // Everything else at once (the panel reloads this after every message sent).
    const read = conversation && req.nextUrl.searchParams.get("peek") !== "1";
    const [contact, pendingTransfer] = await Promise.all([getContactDetail(id), pendingTransferFor(id), read ? markRead(id) : null]);
    if (!contact) return NextResponse.json({ error: "Contato não encontrado." }, { status: 404 });
    if (read) contact.unreadCount = 0;
    if (!conversation) return NextResponse.json({ contact: { ...contact, messages: [], lastMessagePreview: null, conversationHidden: true, pendingTransfer } });
    return NextResponse.json({ contact: { ...contact, pendingTransfer } });
  } catch (err) {
    return crmErrorResponse(err, "api/crm/contacts/[id] GET");
  }
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = await crmActorFromRequest(req);
  if (actor instanceof NextResponse) return actor;
  const { id } = await params;
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "Requisição inválida." }, { status: 400 });
  try {
    const { ownerId } = await requireContact(actor, id);
    const keys = Object.keys(body);
    if (keys.some((k) => PIPELINE_FIELDS.includes(k) || k === "ownerId")) requireCap(actor, "editPipeline");
    if (keys.some((k) => !PIPELINE_FIELDS.includes(k) && k !== "ownerId")) requireCap(actor, "editContacts");
    if (body.archived !== undefined) requireCap(actor, "archiveContacts");
    requireOwnerChange(actor, body.ownerId, ownerId);
    const found = await updateContact(id, body, actor);
    if (!found) return NextResponse.json({ error: "Contato não encontrado." }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return crmErrorResponse(err, "api/crm/contacts/[id] PATCH");
  }
}
