// Server-only. "Imagem de cada contato" (asked by Vitor, dez/2026): the
// ready-made studies of a prospecting base, one image per company, named
// "0001 - Nome da Empresa.png". The browser sends the file names first and
// gets back which contact each one belongs to (by the company name), then
// uploads the matched files one by one; each goes straight to Meta and the
// CRM keeps only Meta's media id (Meta keeps the image 30 days). A campaign
// whose template has an image on top sends each contact its own image; a
// contact without one is left out ("Sem imagem enviada").

import { getDb } from "./db";
import { CrmInputError, CrmNotFoundError, iso, type CrmActor } from "./crm-core";
import { CONTACT_IMAGE_DAYS, contactImageCaseKey, contactImageKey, matchImageFiles } from "./crm-campaign-rules";
import { cleanFileName, detectType } from "./crm-files";
import { uploadMedia } from "./whatsapp";

/** WhatsApp takes images up to 5 MB; one request to the server carries up to ~4.5 MB. */
export const CONTACT_IMAGE_MAX_BYTES = 4 * 1024 * 1024;
const MAX_FILES = 5000;

export type ContactImageMatch = { file: string; contactId: string; contactName: string; hadImage: boolean };

/** Which contact each file name belongs to (the contacts this person can see, not archived). Reads only. */
export async function matchContactImages(
  filesRaw: unknown,
  visibleTo: string | null
): Promise<{ matches: ContactImageMatch[]; unmatched: string[] }> {
  if (!Array.isArray(filesRaw)) throw new CrmInputError("Envie a lista de arquivos.");
  const files = filesRaw
    .filter((f): f is string => typeof f === "string" && f.trim().length > 0)
    .map((f) => f.slice(0, 300))
    .slice(0, MAX_FILES);
  if (files.length === 0) throw new CrmInputError("Nenhum arquivo escolhido.");
  const db = await getDb();
  const { rows } = await db.query<{ id: string; name: string; company: string | null; has_image: boolean }>(
    `SELECT c.id, c.name, co.name AS company,
            EXISTS (SELECT 1 FROM crm_contact_images ci WHERE ci.contact_id = c.id AND ci.uploaded_at > now() - interval '${CONTACT_IMAGE_DAYS} days') AS has_image
     FROM crm_contacts c LEFT JOIN crm_companies co ON co.id = c.company_id
     WHERE c.archived_at IS NULL ${visibleTo ? "AND (c.owner_id = $1 OR c.owner_id IS NULL)" : ""}
     -- The spreadsheet's order: a whole import shares one created_at, but its
     -- "created" events were written row by row (seq). Contacts with the same
     -- name get their images in that order ("Nome.png", "Nome (2).png"…).
     ORDER BY c.created_at,
              (SELECT min(e.seq) FROM crm_events e WHERE e.contact_id = c.id AND e.kind = 'created'),
              c.id`,
    visibleTo ? [visibleTo] : []
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  const { matches, unmatched } = matchImageFiles(
    files,
    rows.map((r) => ({
      id: r.id,
      keys: [contactImageKey(r.name), contactImageKey(r.company ?? "")],
      caseKeys: [contactImageCaseKey(r.name), contactImageCaseKey(r.company ?? "")],
    }))
  );
  return {
    matches: matches.map((m) => ({ file: m.file, contactId: m.contactId, contactName: byId.get(m.contactId)!.name, hadImage: byId.get(m.contactId)!.has_image })),
    unmatched,
  };
}

/** Sends one contact's image to Meta and keeps its id (a new one replaces the old). */
export async function saveContactImage(contactId: string, file: { name: unknown; bytes: Buffer }, actor: NonNullable<CrmActor>): Promise<void> {
  const name = cleanFileName(file.name);
  if (file.bytes.length === 0) throw new CrmInputError("O arquivo está vazio.");
  if (file.bytes.length > CONTACT_IMAGE_MAX_BYTES) throw new CrmInputError(`${name}: grande demais (o limite é 4 MB).`);
  const mime = detectType(name, file.bytes);
  if (mime !== "image/jpeg" && mime !== "image/png") throw new CrmInputError(`${name}: envie a imagem em JPG ou PNG.`);
  const db = await getDb();
  const exists = await db.query(`SELECT 1 FROM crm_contacts WHERE id = $1`, [contactId]);
  if (!exists.rows[0]) throw new CrmNotFoundError("Contato não encontrado.");
  const mediaId = await uploadMedia(file.bytes, mime, name);
  await db.query(
    `INSERT INTO crm_contact_images (contact_id, media_id, file_name, mime, size_bytes, uploaded_by, uploaded_by_name)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (contact_id) DO UPDATE SET media_id = EXCLUDED.media_id, file_name = EXCLUDED.file_name, mime = EXCLUDED.mime,
       size_bytes = EXCLUDED.size_bytes, uploaded_at = now(), uploaded_by = EXCLUDED.uploaded_by, uploaded_by_name = EXCLUDED.uploaded_by_name`,
    [contactId, mediaId, name, mime, file.bytes.length, actor.userId, actor.userName]
  );
}

/** The contact's image on Meta, while it's still there. */
export async function contactImage(contactId: string): Promise<{ mediaId: string; fileName: string; uploadedAt: string } | null> {
  const db = await getDb();
  const { rows } = await db.query<{ media_id: string; file_name: string; uploaded_at: Date }>(
    `SELECT media_id, file_name, uploaded_at FROM crm_contact_images WHERE contact_id = $1 AND uploaded_at > now() - interval '${CONTACT_IMAGE_DAYS} days'`,
    [contactId]
  );
  const r = rows[0];
  return r ? { mediaId: r.media_id, fileName: r.file_name, uploadedAt: iso(r.uploaded_at)! } : null;
}
