// Server-only. Legado Financeiro (/financeiro): the partners' own panel.
// Everything it shows lives in one JSON document in Postgres
// (finance_panel); no client name or amount is ever in this repository.

import type { NextRequest } from "next/server";
import { withTransaction, getDb } from "./db";
import { hasDataAccess, sessionScopeFromRequest } from "./auth-context";
import { isFullAdmin, type SessionScope } from "./session-scope";

export const MAX_BYTES = 1_000_000;
const KEEP_VERSIONS = 300;
const PANEL_ID = "legado";

export type PanelAccess = { state: "ok"; scope: SessionScope } | { state: "anonymous" } | { state: "password" } | { state: "denied" };

/** Only an administrador geral (2FA is mandatory for that role) sees the partners' numbers. */
export async function panelAccess(req: NextRequest): Promise<PanelAccess> {
  const scope = await sessionScopeFromRequest(req);
  if (!scope) return { state: "anonymous" };
  if (!isFullAdmin(scope)) return { state: "denied" };
  if (!hasDataAccess(scope)) return { state: "password" };
  return { state: "ok", scope };
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const isId = (v: unknown): boolean => typeof v === "string" && /^[\w-]{1,40}$/.test(v);
const isText = (v: unknown, max: number): boolean => typeof v === "string" && v.length <= max;
const isCents = (v: unknown): boolean => typeof v === "number" && Number.isSafeInteger(v) && Math.abs(v) <= 1e12;
const isNum = (v: unknown, max: number): boolean => typeof v === "number" && v >= 0 && v <= max;
const isMonth = (v: unknown): boolean => typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
const isDate = (v: unknown): boolean => typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(v);
const monthMap = (v: unknown): boolean => isObj(v) && Object.keys(v).every(isMonth);
const list = (v: unknown, max: number, check: (item: Json) => boolean): boolean =>
  Array.isArray(v) && v.length <= max && v.every((item) => isObj(item) && check(item));

/**
 * The panel draws ids, dates and group codes straight into its HTML, so the
 * shape is checked here, on the server, for every save.
 */
export function validPanelData(data: unknown): data is Json {
  if (!isObj(data)) return false;
  const accounts = data.C;
  if (!list(accounts, 200, (c) => isId(c.id) && isText(c.n, 80) && ["rec", "imp", "cus", "des"].includes(c.g as string))) return false;
  const known = new Set((accounts as Json[]).map((c) => c.id));
  if (
    !list(
      data.D,
      5000,
      (i) =>
        isId(i.id) &&
        known.has(i.cat) &&
        isText(i.nome, 120) &&
        isCents(i.v) &&
        isDate(i.data) &&
        typeof i.rep === "boolean" &&
        typeof i.prev === "boolean" &&
        (i.fim === "" || isMonth(i.fim)) &&
        monthMap(i.ok) &&
        Array.isArray(i.pula) &&
        i.pula.every(isMonth)
    )
  )
    return false;
  if (!list(data.K, 500, (k) => isId(k.id) && isText(k.nome, 120) && isCents(k.v) && [0, 1, 2, 3, 4, 5].includes(k.e as number) && isObj(k.f))) return false;
  if (
    !list(
      data.A,
      500,
      (a) => isId(a.id) && isText(a.nome, 120) && ["t", "c", "s"].includes(a.s as string) && ["f", "c", "u", "x"].includes(a.c as string) && isNum(a.l, 1e9) && isNum(a.i, 1e12)
    )
  )
    return false;
  const cfg = data.cfg;
  if (!isObj(cfg) || !isNum(cfg.cx, 100) || !isNum(cfg.lu, 100) || !isCents(cfg.s0)) return false;
  if (cfg.so !== undefined && !(Array.isArray(cfg.so) && cfg.so.length === 3 && cfg.so.every((n) => isText(n, 40)))) return false;
  if (data.meta !== undefined && !(Array.isArray(data.meta) && data.meta.length === 6 && data.meta.every((n) => isNum(n, 1e9) && (n as number) > 0))) return false;
  return monthMap(data.pg) && Object.values(data.pg as Json).every(isObj);
}

export type PanelState = { data: unknown; rev: number };

export async function readPanel(): Promise<PanelState> {
  const db = await getDb();
  const { rows } = await db.query<PanelState>(`SELECT data, rev FROM finance_panel WHERE id = $1`, [PANEL_ID]);
  return rows[0] ?? { data: null, rev: 0 };
}

/**
 * Saves when `rev` is still the current one; otherwise returns what is there
 * now, so one partner never overwrites the other's work without seeing it.
 * The last versions stay in finance_panel_versions.
 */
export async function savePanel(data: Json, rev: number, scope: SessionScope): Promise<{ saved: true; rev: number } | { saved: false; current: PanelState }> {
  const json = JSON.stringify(data);
  return withTransaction(async (client) => {
    const written =
      rev === 0
        ? await client.query<{ rev: number }>(
            `INSERT INTO finance_panel (id, data, rev, updated_by, updated_by_name) VALUES ($1, $2::jsonb, 1, $3, $4)
             ON CONFLICT (id) DO NOTHING RETURNING rev`,
            [PANEL_ID, json, scope.userId, scope.userName]
          )
        : await client.query<{ rev: number }>(
            `UPDATE finance_panel SET data = $2::jsonb, rev = rev + 1, updated_by = $3, updated_by_name = $4, updated_at = now()
             WHERE id = $1 AND rev = $5 RETURNING rev`,
            [PANEL_ID, json, scope.userId, scope.userName, rev]
          );
    const saved = written.rows[0];
    if (!saved) {
      const { rows } = await client.query<PanelState>(`SELECT data, rev FROM finance_panel WHERE id = $1`, [PANEL_ID]);
      return { saved: false as const, current: rows[0] ?? { data: null, rev: 0 } };
    }
    await client.query(
      `INSERT INTO finance_panel_versions (panel_id, rev, data, saved_by, saved_by_name) VALUES ($1, $2, $3::jsonb, $4, $5)`,
      [PANEL_ID, saved.rev, json, scope.userId, scope.userName]
    );
    await client.query(`DELETE FROM finance_panel_versions WHERE panel_id = $1 AND rev <= $2`, [PANEL_ID, saved.rev - KEEP_VERSIONS]);
    return { saved: true as const, rev: saved.rev };
  });
}
