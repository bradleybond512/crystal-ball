import type { PanelConfig } from '@/types';

/** Content panels only; the map keeps its existing independent default. */
export const CURATED_PANEL_IDS = [
  'saved-places', 'live-news', 'markets', 'economic', 'tech', 'earthquakes', 'climate', 'space-weather',
  'air-quality', 'nws-alerts', 'global-weather', 'water-quality', 'feed-health', 'pollen',
] as const;

export const WORKSPACE_KEYS = {
  panels: 'crystalball-panels',
  pins: 'crystalball-deck-pins',
  pending: 'cb:workspace-seed-pending-v1',
  complete: 'cb:workspace-seed-v1',
} as const;

// Inspect presence only. No credentials, API data, location values or raw logging.
const EXISTING_PROFILE_KEYS = [
  'crystalball-variant', 'crystalball-layers', 'crystalball-monitors', 'crystalball-disabled-feeds',
  'panel-order', 'crystalball-panel-spans', 'crystalball-panel-col-spans', 'crystalball-classic-view',
  'crystalball-panel-order-v1.9', 'crystalball-critical-top-v2.7.5', 'crystalball-full-panels-visible-v2.7.6',
  'crystalball-layout-reset-v2.5', 'crystalball-runtime-config-removed-v2.5.25', 'cb:onboarding-complete',
  'wm-analytics-consent', 'wm-installation-id',
] as const;

const SEED_VERSION = '1';
type Settings = Record<string, PanelConfig>;
type StorageBoundary = Pick<Storage, 'getItem' | 'setItem'>;
export interface FullWorkspace {
  settings: Settings;
  initialPins?: string[];
  seedStatus: 'existing' | 'persisted' | 'ephemeral' | 'unavailable';
}

function validStoredSettings(raw: string | null): Record<string, unknown> {
  if (raw === null) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch { /* Preserve raw corrupt data; this is a read-only projection. */ }
  return {};
}

/** Read-only projection of layout data retained by the Full startup. */
export function parseStoredPanelOrder(raw: string | null): string[] {
  try {
    const parsed: unknown = raw === null ? null : JSON.parse(raw);
    return Array.isArray(parsed) ? [...new Set(parsed.filter((item): item is string => typeof item === 'string'))] : [];
  } catch { return []; }
}

export function parseStoredPanelSpans(raw: string | null): Record<string, number> {
  return Object.fromEntries(Object.entries(validStoredSettings(raw)).filter((entry): entry is [string, number] =>
    typeof entry[1] === 'number' && Number.isFinite(entry[1]),
  ));
}

/** Only registered settings are mounted. Never write or repair the input here. */
export function projectFullSettings(defaults: Settings, raw: string | null, curated: boolean): Settings {
  const stored = validStoredSettings(raw);
  return Object.fromEntries(Object.entries(defaults).map(([id, config]) => {
    const entry = stored[id];
    const enabled = entry !== null && typeof entry === 'object' && 'enabled' in entry && typeof entry.enabled === 'boolean'
      ? entry.enabled
      : (!curated || id === 'map') && config.enabled;
    return [id, { ...config, enabled }];
  }));
}

/** Settings windows/events share the startup projection without seeding. */
export function readFullWorkspaceSettings(storage: Pick<Storage, 'getItem'>, defaults: Settings, rawOverride?: string): Settings {
  try {
    const raw = rawOverride ?? storage.getItem(WORKSPACE_KEYS.panels);
    const complete = storage.getItem(WORKSPACE_KEYS.complete);
    const pending = storage.getItem(WORKSPACE_KEYS.pending);
    if (raw === null && complete === null && pending === SEED_VERSION && storage.getItem('crystalball-variant') === null) {
      return starterSettings(defaults);
    }
    return projectFullSettings(defaults, raw, complete !== null || pending === SEED_VERSION);
  } catch {
    return projectFullSettings(defaults, null, false);
  }
}

/** Explicit Full edits retain unknown raw fields rather than rewriting the catalog projection. */
export function persistFullWorkspaceChoices(storage: StorageBoundary, settings: Settings, changedKeys: readonly string[]): boolean {
  try {
    const raw = storage.getItem(WORKSPACE_KEYS.panels);
    let merged: Record<string, unknown> = { ...settings };
    if (raw !== null) {
      const stored: unknown = JSON.parse(raw);
      if (stored === null || typeof stored !== 'object' || Array.isArray(stored)) return false;
      merged = { ...stored };
      for (const key of changedKeys) {
        if (!Object.prototype.hasOwnProperty.call(settings, key)) continue;
        const config = settings[key]!;
        const previous = merged[key];
        merged[key] = previous !== null && typeof previous === 'object' && !Array.isArray(previous)
          ? { ...previous, enabled: config.enabled }
          : { ...config };
      }
    }
    const value = JSON.stringify(merged);
    storage.setItem(WORKSPACE_KEYS.panels, value);
    return storage.getItem(WORKSPACE_KEYS.panels) === value;
  } catch { return false; }
}

function starterSettings(defaults: Settings): Settings {
  const allowlist = new Set<string>(CURATED_PANEL_IDS);
  return Object.fromEntries(Object.entries(defaults).map(([id, config]) => [id, {
    ...config,
    enabled: id === 'map' ? config.enabled : allowlist.has(id),
  }]));
}

/**
 * Only unmistakably fresh Full profiles seed. An interrupted seed is resumed
 * only when its versioned intent and exact unedited values prove ownership.
 * Never overwrite a present preference, even after a previous attempt failed.
 */
export function initializeFullWorkspace(storage: StorageBoundary, defaults: Settings): FullWorkspace {
  let raw: string | null;
  let pins: string | null;
  let pending: string | null;
  let complete: string | null;
  let priorEvidence: boolean;
  let variantEvidence: string | null;
  try {
    raw = storage.getItem(WORKSPACE_KEYS.panels);
    pins = storage.getItem(WORKSPACE_KEYS.pins);
    pending = storage.getItem(WORKSPACE_KEYS.pending);
    complete = storage.getItem(WORKSPACE_KEYS.complete);
    variantEvidence = storage.getItem('crystalball-variant');
    priorEvidence = EXISTING_PROFILE_KEYS.some(key => storage.getItem(key) !== null);
  } catch {
    return { settings: projectFullSettings(defaults, null, false), seedStatus: 'unavailable' };
  }
  const existing = (): FullWorkspace => {
    const ownedPending = complete === null && pending === SEED_VERSION && variantEvidence === null;
    const settings = raw === null && ownedPending
      ? starterSettings(defaults)
      : projectFullSettings(defaults, raw, complete !== null || pending === SEED_VERSION);
    return {
      settings,
      // When a pending seed cannot resume, use only enabled starter pins in
      // memory if none were saved. Never replace an explicit or edited list.
      ...(ownedPending && pins === null ? { initialPins: CURATED_PANEL_IDS.filter(id => settings[id]?.enabled) } : {}),
      seedStatus: 'existing',
    };
  };
  if (complete !== null || (pending !== null && pending !== SEED_VERSION)) return existing();
  if (pending === null && (priorEvidence || raw !== null || pins !== null)) return existing();
  // The intent can only be written before any existing-profile evidence.
  // Ordinary startup and onboarding may add evidence after a failed seed.
  // A variant choice is different: it signals uncertain workspace ownership.
  if (pending === SEED_VERSION && variantEvidence !== null) return existing();

  const settings = starterSettings(defaults);
  const starterPins = CURATED_PANEL_IDS.filter(id => Object.prototype.hasOwnProperty.call(defaults, id));
  const settingsValue = JSON.stringify(settings);
  const pinsValue = JSON.stringify(starterPins);
  if ((raw !== null && raw !== settingsValue) || (pins !== null && pins !== pinsValue)) return existing();
  const ephemeral: FullWorkspace = { settings, initialPins: [...starterPins], seedStatus: 'ephemeral' };
  // setItem may return normally without persisting under the app's quota patch.
  // Verify each write before attempting the next. Never remove original keys.
  const ensureAbsentValue = (key: string, value: string): boolean => {
    try {
      const current = storage.getItem(key);
      if (current !== null) return current === value;
      storage.setItem(key, value);
      return storage.getItem(key) === value;
    } catch { return false; }
  };
  if (!ensureAbsentValue(WORKSPACE_KEYS.pending, SEED_VERSION)
    || !ensureAbsentValue(WORKSPACE_KEYS.panels, settingsValue)
    || !ensureAbsentValue(WORKSPACE_KEYS.pins, pinsValue)
    || !ensureAbsentValue(WORKSPACE_KEYS.complete, SEED_VERSION)) return ephemeral;
  return { ...ephemeral, seedStatus: 'persisted' };
}
