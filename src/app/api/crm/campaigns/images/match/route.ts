import { NextRequest, NextResponse } from "next/server";
import { crmActorFromRequest, crmErrorResponse } from "@/lib/crm-auth";
import { requireCap, visibleTo } from "@/lib/crm-access";
import { matchContactImages } from "@/lib/crm-contact-images";

export const runtime = "nodejs";

/** { files: ["0001 - Empresa.png", …] } → which contact each file belongs to, and the ones that match none. Reads only. */
export async function POST(req: NextRequest) {
  const actor = await crmActorFromRequest(req);
  if (actor instanceof NextResponse) return actor;
  const body = (await req.json().catch(() => null)) as { files?: unknown } | null;
  if (!body) return NextResponse.json({ error: "Requisição inválida." }, { status: 400 });
  try {
    requireCap(actor, "editCampaigns");
    return NextResponse.json(await matchContactImages(body.files, visibleTo(actor)));
  } catch (err) {
    return crmErrorResponse(err, "api/crm/campaigns/images/match POST");
  }
}
