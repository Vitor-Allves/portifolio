import { NextRequest, NextResponse } from "next/server";
import { sendDailyLeadSummary } from "@/lib/crm-automations";
import { cronDenied } from "@/lib/cron-auth";

export const runtime = "nodejs";
// Reads today's leads of every ad account (Meta and Google).
export const maxDuration = 60;

/** Resumo do dia de leads por cliente (automação 17): the day before, at 06:00 Brasília by Vercel Cron (vercel.json). Needs CRON_SECRET. */
export async function GET(req: NextRequest) {
  const denied = cronDenied(req, "Resumo de leads não configurado.");
  if (denied) return denied;
  const result = await sendDailyLeadSummary();
  console.log(`[cron] lead-summary: ${result}`);
  return NextResponse.json({ result }, { status: result === "failed" ? 500 : 200, headers: { "Cache-Control": "no-store" } });
}
