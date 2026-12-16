import { NextRequest, NextResponse } from "next/server";
import { crmActorFromRequest, crmErrorResponse } from "@/lib/crm-auth";
import { conversationsOf } from "@/lib/crm-access";
import { atendimentoCounts, listConversations } from "@/lib/crm";

export const runtime = "nodejs";

/**
 * WhatsApp conversations, newest first. ?q=&owner=all|mine|none|<id>&attendant=mine|none|<id>&stage=&tag=&unread=1&waiting=1&ended=1&before=<cursor>&limit=
 * Atendimento: &scope=mine|queue, and &counts=1 adds the tabs' badges.
 */
export async function GET(req: NextRequest) {
  const actor = await crmActorFromRequest(req);
  if (actor instanceof NextResponse) return actor;
  const p = req.nextUrl.searchParams;
  const get = (k: string) => p.get(k)?.trim() || undefined;
  try {
    const result = await listConversations(
      {
        q: get("q"),
        owner: get("owner"),
        attendant: get("attendant"),
        tag: get("tag"),
        currentUserId: actor.userId,
        stage: get("stage"),
        unread: p.get("unread") === "1",
        waiting: p.get("waiting") === "1",
        ended: p.get("ended") === "1",
        scope: p.get("scope") === "mine" ? "mine" : p.get("scope") === "queue" ? "queue" : undefined,
        visibleTo: conversationsOf(actor),
      },
      { before: get("before"), limit: Number(p.get("limit")) || undefined }
    );
    if (p.get("counts") === "1") return NextResponse.json({ ...result, counts: await atendimentoCounts(actor.userId, conversationsOf(actor)) });
    return NextResponse.json(result);
  } catch (err) {
    return crmErrorResponse(err, "api/crm/conversations GET");
  }
}
