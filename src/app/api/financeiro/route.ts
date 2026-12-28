import { NextRequest, NextResponse } from "next/server";
import { MAX_BYTES, panelAccess, readPanel, savePanel, validPanelData } from "@/lib/finance-panel";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function reply(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

async function refused(req: NextRequest): Promise<NextResponse | null> {
  const access = await panelAccess(req);
  if (access.state === "ok") return null;
  return access.state === "anonymous" ? reply({ error: "Não autenticado." }, 401) : reply({ error: "Sem permissão." }, 403);
}

/** The panel's document. With ?rev=N (the version already on screen), answers without the data when nothing changed. */
export async function GET(req: NextRequest) {
  const no = await refused(req);
  if (no) return no;
  try {
    const state = await readPanel();
    if (state.rev > 0 && req.nextUrl.searchParams.get("rev") === String(state.rev)) return reply({ rev: state.rev });
    return reply(state);
  } catch (err) {
    console.error("[financeiro] read failed", err);
    return reply({ error: "Não foi possível abrir os números agora." }, 503);
  }
}

export async function PUT(req: NextRequest) {
  const access = await panelAccess(req);
  if (access.state !== "ok") {
    return access.state === "anonymous" ? reply({ error: "Não autenticado." }, 401) : reply({ error: "Sem permissão." }, 403);
  }
  // The session cookie is SameSite=Lax already; this also refuses another site's page outright.
  const site = req.headers.get("sec-fetch-site");
  if ((site && site !== "same-origin") || !req.headers.get("content-type")?.startsWith("application/json")) {
    return reply({ error: "Requisição inválida." }, 403);
  }
  // Read to the end before refusing: answering mid-upload can drop the connection
  // instead of showing the message (the host already caps the body's size).
  const text = await req.text();
  if (Buffer.byteLength(text) > MAX_BYTES) return reply({ error: "São dados demais para salvar de uma vez." }, 413);
  let body: { rev?: unknown; data?: unknown } | null;
  try {
    body = JSON.parse(text) as { rev?: unknown; data?: unknown } | null;
  } catch {
    return reply({ error: "Requisição inválida." }, 400);
  }
  const rev = body?.rev;
  const data = body?.data;
  if (typeof rev !== "number" || !Number.isSafeInteger(rev) || rev < 0 || !validPanelData(data)) {
    return reply({ error: "Algum valor não está no formato certo. Nada foi salvo." }, 400);
  }
  try {
    const result = await savePanel(data, rev, access.scope);
    return result.saved ? reply({ rev: result.rev }) : reply(result.current, 409);
  } catch (err) {
    console.error("[financeiro] save failed", err);
    return reply({ error: "Não foi possível salvar agora." }, 503);
  }
}
