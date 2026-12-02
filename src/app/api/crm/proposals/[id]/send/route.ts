import { NextRequest, NextResponse } from "next/server";
import { crmActorFromRequest } from "@/lib/crm-auth";

export const runtime = "nodejs";

/** Registers that the proposal was sent ({ channel: link | whatsapp | email | pdf | presencial }); the link is created if missing. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = await crmActorFromRequest(req);
  if (actor instanceof NextResponse) return actor;
  void params;
  // Propostas left the CRM (dez/2026): they're made outside it now. Links
  // already sent keep opening (/proposta/[token]); nothing new is created.
  return NextResponse.json({ error: "As propostas não são mais criadas pelo CRM." }, { status: 410 });
}
