import { NextRequest, NextResponse } from "next/server";
import { crmActorFromRequest } from "@/lib/crm-auth";

export const runtime = "nodejs";

/** Which release is live (the commit, inlined at build time; empty locally). The CRM compares it with its own to offer a reload. */
export async function GET(req: NextRequest) {
  const actor = await crmActorFromRequest(req);
  if (actor instanceof NextResponse) return actor;
  return NextResponse.json({ build: process.env.CRM_BUILD_ID ?? "" }, { headers: { "Cache-Control": "no-store" } });
}
