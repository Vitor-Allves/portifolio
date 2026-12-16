import { NextRequest, NextResponse } from "next/server";
import { cronDenied } from "@/lib/cron-auth";
import { runCampaignScheduler } from "@/lib/crm-campaign-scheduler";

export const runtime = "nodejs";
// Sends for ~40 s per run; the rest is headroom for one slow answer from Meta.
export const maxDuration = 60;

/**
 * Campanhas sem a página aberta, every minute by Vercel Cron (vercel.json):
 * starts the campaigns scheduled for now and keeps sending the ones under
 * way. Needs CRON_SECRET (cron-auth). The path in vercel.json ends with "/"
 * (trailingSlash): Vercel Cron doesn't follow the redirect the bare path gets.
 */
export async function GET(req: NextRequest) {
  const denied = cronDenied(req, "Envio de campanhas pelo servidor não configurado.");
  if (denied) return denied;
  // Where Meta fetches the "Estudo exclusivo" images: the site's public address.
  const production = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  const origin = production ? `https://${production}` : req.nextUrl.origin;
  try {
    const run = await runCampaignScheduler(origin);
    // One line when something happened, so the scheduler's work can be checked in the runtime logs.
    if (run.started || run.notStarted || run.sent) console.log("[cron] campaigns", run);
    return NextResponse.json(run, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[cron/campaigns] failed", err);
    return NextResponse.json({ error: "Falha no envio das campanhas." }, { status: 500 });
  }
}
