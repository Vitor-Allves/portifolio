import { NextRequest, NextResponse } from "next/server";
import { checkClientLeadsIfDue } from "@/lib/crm-automations";
import { cronDenied } from "@/lib/cron-auth";

export const runtime = "nodejs";
// Reads today's leads of every ad account (Meta and Google).
export const maxDuration = 60;

/**
 * Lead novo de cliente (automação 17), every 5 minutes by Vercel Cron
 * (vercel.json) — with the CRM open or not. Needs CRON_SECRET (cron-auth).
 */
export async function GET(req: NextRequest) {
  const denied = cronDenied(req, "Aviso de lead de cliente não configurado.");
  if (denied) return denied;
  const result = await checkClientLeadsIfDue({ fromScheduler: true });
  return NextResponse.json({ result }, { status: result === "failed" ? 500 : 200, headers: { "Cache-Control": "no-store" } });
}
