import { NextRequest, NextResponse } from "next/server";
import { crmActorFromRequest, crmErrorResponse } from "@/lib/crm-auth";
import { listProposals } from "@/lib/crm-proposals";

export const runtime = "nodejs";

/** Proposals this person may see: ?status&owner&q&dealId&contactId&page. */
export async function GET(req: NextRequest) {
  const actor = await crmActorFromRequest(req);
  if (actor instanceof NextResponse) return actor;
  const p = req.nextUrl.searchParams;
  try {
    const owner = p.get("owner");
    const result = await listProposals(actor, {
      status: p.get("status"),
      ownerId: owner === "mine" ? actor.userId : owner,
      q: p.get("q"),
      dealId: p.get("dealId"),
      contactId: p.get("contactId"),
      page: Number(p.get("page") ?? 1) || 1,
      pageSize: Number(p.get("pageSize") ?? 50) || 50,
    });
    return NextResponse.json(result);
  } catch (err) {
    return crmErrorResponse(err, "api/crm/proposals GET");
  }
}

/** New proposal for an opportunity: { dealId, templateId?, ...fields }. */
export async function POST(req: NextRequest) {
  const actor = await crmActorFromRequest(req);
  if (actor instanceof NextResponse) return actor;
  // Propostas left the CRM (dez/2026): they're made outside it now. Links
  // already sent keep opening (/proposta/[token]); nothing new is created.
  return NextResponse.json({ error: "As propostas não são mais criadas pelo CRM." }, { status: 410 });
}
