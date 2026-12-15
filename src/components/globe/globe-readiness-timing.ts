export type GlobeReadinessRecord =
  | { milestone: 'first-render' | 'tiles-ready'; elapsedMs: number; providerPath: string }
  | { milestone: 'tiles-unavailable'; reason: 'queue-not-observed' | 'queue-not-drained'; providerPath: string };

interface EventSource<T> { addEventListener(listener: (value: T) => void): () => void }

interface ReadinessScene {
  postRender: EventSource<void>;
  globe: { tileLoadProgressEvent: EventSource<number> };
}

export function trackGlobeReadiness(
  scene: ReadinessScene,
  entryStartedMs: number,
  now: () => number,
  providerPath: () => string,
  emit: (record: GlobeReadinessRecord) => void,
): () => void {
  let active = true;
  let firstRendered = false;
  let queueObserved = false;
  let queueDrained = false;
  let tilesReady = false;
  let queueProviderPath = 'pending';

  function currentProviderPath() {
    const path = providerPath();
    if (path !== queueProviderPath) {
      queueProviderPath = path;
      queueObserved = false;
      queueDrained = false;
    }
    return path;
  }

  const removeRender = scene.postRender.addEventListener(() => {
    if (!active) return;
    const path = currentProviderPath();
    if (!firstRendered) {
      firstRendered = true;
      emit({ milestone: 'first-render', elapsedMs: Math.round(now() - entryStartedMs), providerPath: path });
    }
    if (queueObserved && queueDrained && !tilesReady) {
      tilesReady = true;
      emit({ milestone: 'tiles-ready', elapsedMs: Math.round(now() - entryStartedMs), providerPath: path });
      release(false);
    }
  });
  const removeProgress = scene.globe.tileLoadProgressEvent.addEventListener(queueLength => {
    if (!active) return;
    if (currentProviderPath() === 'pending') return;
    if (queueLength > 0) {
      queueObserved = true;
      queueDrained = false;
    } else if (queueObserved && queueLength === 0) {
      queueDrained = true;
    }
  });

  function release(reportUnavailable: boolean) {
    if (!active) return;
    const path = currentProviderPath();
    active = false;
    removeRender();
    removeProgress();
    if (reportUnavailable && !tilesReady) {
      emit({
        milestone: 'tiles-unavailable',
        reason: queueObserved ? 'queue-not-drained' : 'queue-not-observed',
        providerPath: path,
      });
    }
  }

  return () => release(true);
}
