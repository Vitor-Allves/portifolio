import { NextRequest, NextResponse } from "next/server";
import { crmActorFromRequest, crmErrorResponse } from "@/lib/crm-auth";
import { latestInboundInWindow, markInboundRead } from "@/lib/crm";
import { requireCap, requireContact } from "@/lib/crm-access";
import { isWhatsAppConfigured, markRead } from "@/lib/whatsapp";

export const runtime = "nodejs";

/**
 * Like WhatsApp Web with the chat open: the contact's new messages get the
 * blue ticks on their phone. `typing: true` (sent while someone writes the
 * answer) also shows "digitando…" to the contact for a few seconds. Best
 * effort: WhatsApp refusing it never shows as an error on the screen.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = await crmActorFromRequest(req);
  if (actor instanceof NextResponse) return actor;
  const { id } = await params;
  const body = (await req.json().catch(() => null)) as { typing?: unknown } | null;
  try {
    await requireContact(actor, id);
    requireCap(actor, "sendWhatsApp");
    if (!isWhatsAppConfigured()) return NextResponse.json({ ok: true, marked: false });
    const typing = body?.typing === true;
    const newest = await markInboundRead(id);
    const target = typing ? await latestInboundInWindow(id) : newest;
    if (!target) return NextResponse.json({ ok: true, marked: false });
    try {
      await markRead(target, { typing });
    } catch (err) {
      console.warn("[api/crm/contacts/[id]/messages/read] WhatsApp não aceitou a marcação de lida", err instanceof Error ? err.message : err);
      return NextResponse.json({ ok: true, marked: false });
    }
    return NextResponse.json({ ok: true, marked: true });
  } catch (err) {
    return crmErrorResponse(err, "api/crm/contacts/[id]/messages/read POST");
  }
}
