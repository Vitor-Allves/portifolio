import { NextRequest, NextResponse } from "next/server";
import { crmActorFromRequest, crmErrorResponse } from "@/lib/crm-auth";
import { CrmInputError, CrmNotFoundError } from "@/lib/crm-core";
import { requireCap, requireContact } from "@/lib/crm-access";
import { CONTACT_IMAGE_MAX_BYTES, contactImage, saveContactImage } from "@/lib/crm-contact-images";
import { fetchMedia } from "@/lib/whatsapp";

export const runtime = "nodejs";
export const maxDuration = 60;

/** The contact's image for campaigns (multipart: file), sent straight to Meta. JPG/PNG up to 4 MB. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = await crmActorFromRequest(req);
  if (actor instanceof NextResponse) return actor;
  const { id } = await params;
  try {
    requireCap(actor, "editCampaigns");
    await requireContact(actor, id, "view");
    const length = Number(req.headers.get("content-length") ?? 0);
    if (length > CONTACT_IMAGE_MAX_BYTES + 64 * 1024) throw new CrmInputError("Imagem grande demais: o limite é 4 MB.");
    const form = await req.formData().catch(() => null);
    const file = form?.get("file");
    if (!file || typeof file === "string") throw new CrmInputError("Envie a imagem.");
    await saveContactImage(id, { name: file.name, bytes: Buffer.from(await file.arrayBuffer()) }, actor);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return crmErrorResponse(err, "api/crm/contacts/[id]/campaign-image POST");
  }
}

/** The image itself (from Meta), for the preview on the campaign screen. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = await crmActorFromRequest(req);
  if (actor instanceof NextResponse) return actor;
  const { id } = await params;
  try {
    requireCap(actor, "editCampaigns");
    await requireContact(actor, id, "view");
    const img = await contactImage(id);
    if (!img) throw new CrmNotFoundError("Este contato não tem imagem.");
    const media = await fetchMedia(img.mediaId);
    const mime = media.mime === "image/png" ? "image/png" : "image/jpeg";
    return new NextResponse(media.body, {
      headers: { "Content-Type": mime, "Cache-Control": "private, max-age=600", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox; default-src 'none'" },
    });
  } catch (err) {
    return crmErrorResponse(err, "api/crm/contacts/[id]/campaign-image GET");
  }
}
