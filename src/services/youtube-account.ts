import { tryInvokeTauri } from '@/services/tauri-bridge';
import { isDesktopRuntime } from '@/services/runtime';

const CONNECTED_KEY = 'wm-youtube-connected';

export function isYouTubeConnected(): boolean {
  // In a regular browser the user is already authenticated to YouTube via
  // their cookie jar, so the in-app "connected" flag is always true in web.
  if (!isDesktopRuntime()) return true;
  return localStorage.getItem(CONNECTED_KEY) === 'true';
}

export function setYouTubeConnected(val: boolean): void {
  localStorage.setItem(CONNECTED_KEY, String(val));
}

export function signInToYouTube(): void {
  if (!isDesktopRuntime()) {
 // Web: YouTube auth is cookie-based in the browser; opening youtube.com
 // in a new tab lets the user sign in there if they aren't already.
 window.open('https://www.youtube.com/', '_blank', 'noopener');
 return;
  }
  void tryInvokeTauri('open_youtube_login');
}

export function signOutOfYouTube(): void {
  if (!isDesktopRuntime()) {
 window.open('https://www.youtube.com/logout', '_blank', 'noopener');
 return;
  }
  void tryInvokeTauri('open_youtube_logout');
}

const accountUpdates = new WeakMap<Document, EventTarget>();

function updatesFor(doc: Document): EventTarget {
  const existing = accountUpdates.get(doc);
  if (existing) return existing;

  // A sign-in can finish after Settings closes, so the document owns the flag.
  const updates = new EventTarget();
  const setConnected = (connected: boolean) => {
    setYouTubeConnected(connected);
    updates.dispatchEvent(new Event('change'));
  };
  doc.addEventListener('wm:youtube-signed-in', () => setConnected(true));
  doc.addEventListener('wm:youtube-signed-out', () => setConnected(false));
  accountUpdates.set(doc, updates);
  return updates;
}

export function initYouTubeAccountListeners(onUpdate: () => void): () => void {
  const updates = updatesFor(document);
  const refresh = () => onUpdate();
  updates.addEventListener('change', refresh);
  return () => updates.removeEventListener('change', refresh);
}
