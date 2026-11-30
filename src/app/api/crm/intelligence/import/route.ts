import { NextRequest, NextResponse } from "next/server";
import { crmActorFromRequest, crmErrorResponse } from "@/lib/crm-auth";
import { importIntelligenceClients } from "@/lib/crm-intelligence-import";

export const runtime = "nodejs";

/** Brings Legado Intelligence clients into the CRM: { ids: client_access ids, status?: onboarding|ativo|pausado }. Administrador and Gestor. */
export async function POST(req: NextRequest) {
  const actor = await crmActorFromRequest(req);
  if (actor instanceof NextResponse) return actor;
  const body = (await req.json().catch(() => null)) as { ids?: unknown; status?: unknown } | null;
  try {
    const results = await importIntelligenceClients(actor, body ?? {});
    return NextResponse.json({ results });
  } catch (err) {
    return crmErrorResponse(err, "api/crm/intelligence/import POST");
  }
}
