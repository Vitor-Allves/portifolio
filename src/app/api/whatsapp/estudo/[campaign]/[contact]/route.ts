import { NextRequest, NextResponse } from "next/server";
import { estudoImageContact } from "@/lib/crm-campaigns";
import { renderProspectCard } from "@/lib/crm-prospect-card";

export const runtime = "nodejs";

/**
 * The "Estudo exclusivo" image of one contact of a campaign, fetched by Meta
 * when the campaign's template goes out (the image on top of the message).
 * Meta has no session, so this route sits outside the login check (see
 * src/proxy.ts) and lets in only the campaign's random key, for a contact
 * that is one of its recipients. Anything else is a plain 404.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ campaign: string; contact: string }> }) {
  const { campaign, contact } = await params;
  const token = req.nextUrl.searchParams.get("t") ?? "";
  try {
    const c = await estudoImageContact(campaign, contact, token);
    if (!c) return new NextResponse("Não encontrado.", { status: 404 });
    const image = await renderProspectCard(c);
    return new NextResponse(image.body, {
      headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=86400", "X-Robots-Tag": "noindex" },
    });
  } catch (err) {
    console.error("[api/whatsapp/estudo] GET", err);
    return new NextResponse("Erro ao gerar a imagem.", { status: 500 });
  }
}
