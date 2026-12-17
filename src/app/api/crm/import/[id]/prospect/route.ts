import { NextRequest, NextResponse } from "next/server";
import { writeAudit } from "@/lib/audit-log";
import { crmActorFromRequest, crmErrorResponse } from "@/lib/crm-auth";
import { requireCap } from "@/lib/crm-access";
import { importToProspects } from "@/lib/crm-import";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * "Transformar em base de prospecção": the import's contacts that haven't
 * answered (and nobody worked on) stop counting as leads until they answer.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = await crmActorFromRequest(req);
  if (actor instanceof NextResponse) return actor;
  const { id } = await params;
  try {
    requireCap(actor, "importContacts");
    const result = await importToProspects(id, actor);
    if (!result) return NextResponse.json({ error: "Importação não encontrada, desfeita ou já na base de prospecção." }, { status: 404 });
    await writeAudit({
      actorUserId: actor.userId,
      actorLabel: actor.userName,
      actorKind: "admin",
      action: "crm.import_prospect",
      targetType: "crm_import",
      targetId: id,
      metadata: result,
    });
    return NextResponse.json(result);
  } catch (err) {
    return crmErrorResponse(err, "api/crm/import/[id]/prospect POST");
  }
}
