import { getApiBaseUrl } from '@/services/runtime';
import { isFeatureAvailable } from '@/services/runtime-config';

export interface ReliefWebReport {
  id: string | null;
  title: string | null;
  date: string | null;
  country: string | null;
  countries: string[];
  source: string | null;
  url: string | null;
  format: string | null;
  themes: string[];
  summary: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function textList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => text(item) !== null) : [];
}

function webReports(payload: unknown): unknown[] {
  if (!isRecord(payload) || !Array.isArray(payload.reports)) return [];
  if (payload.degraded !== undefined && payload.degraded !== false) return [];
  return payload.reports;
}

function normalizeReports(payload: unknown): ReliefWebReport[] {
  const desktop = Array.isArray(payload);
  const rows: unknown[] = desktop ? payload : webReports(payload);
  const reports: ReliefWebReport[] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const title = text(row.title);
    if (!title) continue;
    const countries = textList(row.countries);
    reports.push({
      id: text(row.id),
      title,
      date: text(row.date),
      country: desktop ? text(row.country) : countries[0] ?? null,
      countries,
      source: text(row.source),
      url: text(desktop ? row.url : row.link),
      format: text(row.format),
      themes: textList(row.themes),
      summary: text(desktop ? row.summary : row.body),
    });
  }
  return reports;
}

export async function fetchReliefWebCrises(): Promise<ReliefWebReport[]> {
  if (!isFeatureAvailable('reliefwebCrises')) return [];
  try {
    const res = await fetch(`${getApiBaseUrl()}/api/reliefweb-crises`);
    if (!res.ok) return [];
    return normalizeReports(await res.json());
  } catch {
    return [];
  }
}
