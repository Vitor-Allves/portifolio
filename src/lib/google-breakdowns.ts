// Google Ads breakdowns (google-ads-types.ts: GoogleBreakdowns) summed into
// the rows the Visão geral blocks and the PDF show. Client-safe: no fetching.

import type { GoogleBreakdowns, GoogleConversionActionRow, GoogleSegmentMetrics } from "./google-ads-types";
import { GOOGLE_DAY_LABEL, GOOGLE_DAY_ORDER, GOOGLE_DEVICE_LABEL } from "./google-ads-types";

export type GoogleSegmentSummary = GoogleSegmentMetrics & { key: string; label: string };
export type GoogleConversionActionSummary = { name: string; category: string | null; conversions: number; value: number };

export function aggregateSegments<T extends GoogleSegmentMetrics>(rows: T[], keyOf: (r: T) => string, labelOf: (key: string) => string): GoogleSegmentSummary[] {
  const map = new Map<string, GoogleSegmentSummary>();
  for (const r of rows) {
    const key = keyOf(r);
    const a = map.get(key) ?? { key, label: labelOf(key), spend: 0, impressions: 0, clicks: 0, conversions: 0, conversionsValue: 0 };
    a.spend += r.spend;
    a.impressions += r.impressions;
    a.clicks += r.clicks;
    a.conversions += r.conversions;
    a.conversionsValue += r.conversionsValue;
    map.set(key, a);
  }
  return [...map.values()];
}

/** One row per conversion action (summed across campaigns/accounts), most conversions first. */
export function aggregateConversionActions(rows: GoogleConversionActionRow[]): GoogleConversionActionSummary[] {
  const map = new Map<string, GoogleConversionActionSummary>();
  for (const r of rows) {
    const a = map.get(r.actionName) ?? { name: r.actionName, category: r.category, conversions: 0, value: 0 };
    a.conversions += r.conversions;
    a.value += r.conversionsValue;
    map.set(r.actionName, a);
  }
  return [...map.values()].sort((a, b) => b.conversions - a.conversions);
}

export function summarizeDevices(b: Pick<GoogleBreakdowns, "devices">): GoogleSegmentSummary[] {
  return aggregateSegments(b.devices, (r) => r.device, (k) => GOOGLE_DEVICE_LABEL[k] ?? k).sort((a, b) => b.spend - a.spend);
}

/** The `limit` regions with the most spend. */
export function summarizeRegions(b: Pick<GoogleBreakdowns, "regions">, limit = 10): GoogleSegmentSummary[] {
  return aggregateSegments(b.regions, (r) => r.region, (k) => k)
    .sort((a, b) => b.spend - a.spend)
    .slice(0, limit);
}

export function summarizeDays(b: Pick<GoogleBreakdowns, "hours">): GoogleSegmentSummary[] {
  return aggregateSegments(b.hours, (r) => r.dayOfWeek, (k) => GOOGLE_DAY_LABEL[k] ?? k).sort(
    (a, b) => GOOGLE_DAY_ORDER.indexOf(a.key) - GOOGLE_DAY_ORDER.indexOf(b.key)
  );
}

/** The `limit` hours of the day with the most conversions (then clicks). */
export function summarizeBestHours(b: Pick<GoogleBreakdowns, "hours">, limit = 6): GoogleSegmentSummary[] {
  return aggregateSegments(b.hours, (r) => String(r.hour), (k) => `${k.padStart(2, "0")}h`)
    .filter((h) => h.conversions > 0 || h.clicks > 0)
    .sort((a, b) => b.conversions - a.conversions || b.clicks - a.clicks)
    .slice(0, limit);
}
