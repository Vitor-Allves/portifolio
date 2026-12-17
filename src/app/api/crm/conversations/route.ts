import { NextRequest, NextResponse } from "next/server";
import { crmActorFromRequest, crmErrorResponse } from "@/lib/crm-auth";
import { conversationsOf } from "@/lib/crm-access";
import { atendimentoCounts, atendimentoTeam, isConversationSort, listConversations } from "@/lib/crm";
import { CrmForbiddenError } from "@/lib/crm-core";

export const runtime = "nodejs";

/**
 * WhatsApp conversations, newest first. ?q=&owner=all|mine|none|<id>&attendant=mine|none|<id>&stage=&tag=&unread=1&waiting=1&ended=1&before=<cursor>&limit=
 * Atendimento: &scope=mine|queue, and &counts=1 adds the tabs' badges.
 * &scope=team (&person=<id>): the others' conversations, for who sees every
 * conversation; with &counts=1 also each person's numbers.
 * Atendimento's order and filters: &sort=recent|waiting_long|waiting_short|contact_long|name_asc|name_desc,
 * &waiting_min=<minutes> (waiting for us at least that long), &awaiting=1 (ours is the newest).
 */
export async function GET(req: NextRequest) {
  const actor = await crmActorFromRequest(req);
  if (actor instanceof NextResponse) return actor;
  const p = req.nextUrl.searchParams;
  const get = (k: string) => p.get(k)?.trim() || undefined;
  try {
    const scope = p.get("scope");
    const team = scope === "team";
    const sort = p.get("sort");
    if (team && conversationsOf(actor) !== null) throw new CrmForbiddenError("Seu perfil vê só as próprias conversas.");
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
        scope: scope === "mine" || scope === "queue" || scope === "team" ? scope : undefined,
        person: team ? get("person") : undefined,
        waitingMin: Math.max(0, Math.min(60 * 24 * 30, Number(p.get("waiting_min")) || 0)) || undefined,
        awaitingContact: p.get("awaiting") === "1",
        sort: isConversationSort(sort) ? sort : undefined,
        visibleTo: conversationsOf(actor),
      },
      { before: get("before"), limit: Number(p.get("limit")) || undefined }
    );
    if (p.get("counts") === "1") {
      const [counts, people] = await Promise.all([atendimentoCounts(actor.userId, conversationsOf(actor)), team ? atendimentoTeam(actor.userId) : null]);
      return NextResponse.json({ ...result, counts, ...(people ? { team: people } : {}) });
    }
    return NextResponse.json(result);
  } catch (err) {
    return crmErrorResponse(err, "api/crm/conversations GET");
  }
}
