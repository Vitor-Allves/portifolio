import { readFile } from "fs/promises";
import path from "path";
import type { NextRequest } from "next/server";
import { panelAccess } from "@/lib/finance-panel";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Two self-contained pages, outside the site's layout: the entrance, and the
// panel itself (sent only to who may see it, and still without any number:
// those come from /api/financeiro).
const files = new Map<string, Promise<string>>();
function page(name: "entrada" | "painel"): Promise<string> {
  let html = files.get(name);
  if (!html) {
    html = readFile(path.join(process.cwd(), "src/app/financeiro", `${name}.html`), "utf8");
    html.catch(() => files.delete(name));
    files.set(name, html);
  }
  return html;
}

export async function GET(req: NextRequest) {
  const access = await panelAccess(req);
  const html =
    access.state === "ok" ? await page("painel") : (await page("entrada")).replace('data-estado="anonymous"', `data-estado="${access.state}"`);
  return new Response(html, {
    status: access.state === "denied" ? 403 : 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}
