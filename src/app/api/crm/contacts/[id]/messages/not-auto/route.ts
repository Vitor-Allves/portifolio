import { NextRequest, NextResponse } from "next/server";
import { crmActorFromRequest, crmErrorResponse } from "@/lib/crm-auth";
import { CrmInputError, markNotAutoReply } from "@/lib/crm";
import { requireCap, requireContact } from "@/lib/crm-access";

export const runtime = "nodejs";

/**
 * "É de uma pessoa": a message the CRM took for the phone's own answer
 * (resposta automática, v41) was the contact writing. It then counts as
 * theirs — Atendimento, reply to the campaign, lead — like any answer.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = await crmActorFromRequest(req);
  if (actor instanceof NextResponse) return actor;
  const { id } = await params;
  const body = (await req.json().catch(() => null)) as { messageId?: unknown } | null;
  try {
    await requireContact(actor, id);
    requireCap(actor, "sendWhatsApp");
    const messageId = typeof body?.messageId === "string" ? body.messageId : "";
    if (!messageId) throw new CrmInputError("Escolha a mensagem.");
    const changed = await markNotAutoReply(id, messageId, actor);
    if (!changed) throw new CrmInputError("Essa mensagem já conta como resposta.");
    return NextResponse.json({ ok: true });
  } catch (err) {
    return crmErrorResponse(err, "api/crm/contacts/[id]/messages/not-auto POST");
  }
}
