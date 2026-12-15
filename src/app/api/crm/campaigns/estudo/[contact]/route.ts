import { NextRequest, NextResponse } from "next/server";
import { crmActorFromRequest, crmErrorResponse } from "@/lib/crm-auth";
import { canSee, requireCap } from "@/lib/crm-access";
import { estudoPreviewContact } from "@/lib/crm-campaigns";
import { CrmNotFoundError } from "@/lib/crm-core";
import { renderProspectCard } from "@/lib/crm-prospect-card";

export const runtime = "nodejs";

/** The "Estudo exclusivo" image of one contact, for the preview on the campaign screen. Reads only. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ contact: string }> }) {
  const actor = await crmActorFromRequest(req);
  if (actor instanceof NextResponse) return actor;
  const { contact } = await params;
  try {
    requireCap(actor, "editCampaigns");
    const c = await estudoPreviewContact(contact);
    if (!c || !canSee(actor, c.ownerId)) throw new CrmNotFoundError("Contato não encontrado.");
    const image = await renderProspectCard(c);
    return new NextResponse(image.body, { headers: { "Content-Type": "image/png", "Cache-Control": "private, max-age=300" } });
  } catch (err) {
    return crmErrorResponse(err, "api/crm/campaigns/estudo GET");
  }
}
