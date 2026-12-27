import { EntityHeatRail } from './EntityHeatRail';
import { RelatedStrip } from './RelatedStrip';

function revealFocusedButton(entries: ResizeObserverEntry[]): void {
  const active = document.activeElement;
  if (!(active instanceof HTMLButtonElement)) return;
  const rail = active.parentElement;
  if (!rail || !entries.some(entry => entry.target === rail) || !rail.clientWidth) return;
  const button = active.getBoundingClientRect();
  if (!button.width || !button.height || getComputedStyle(active).visibility !== 'visible') return;

  const left = rail.getBoundingClientRect().left + rail.clientLeft;
  const right = left + rail.clientWidth;
  if (button.width > rail.clientWidth) {
    rail.scrollLeft += Math.round((button.left + button.right - left - right) / 2);
  } else if (button.left < left) {
    rail.scrollLeft += Math.floor(button.left - left);
  } else if (button.right > right) {
    rail.scrollLeft += Math.ceil(button.right - right);
  }
}

/** Own the sibling rails without changing either rail's stacking context. */
export function mountRelatedRails(parent: HTMLElement): () => void {
  const heat = new EntityHeatRail();
  const related = new RelatedStrip();
  heat.mount(parent);
  related.mount(parent);
  const entity = heat.getElement();
  const strip = related.getElement();

  const syncClearance = () => {
    const height = entity.getBoundingClientRect().height;
    // Entity Heat begins 4px below Related's original top; keep another 4px
    // between the rails without reserving height when Entity Heat is hidden.
    strip.style.setProperty('--related-entity-clearance', height > 0 ? `${height + 8}px` : '0px');
  };
  const resize = new ResizeObserver(entries => {
    revealFocusedButton(entries);
    syncClearance();
  });
  resize.observe(entity, { box: 'border-box' });
  resize.observe(strip, { box: 'border-box' });
  syncClearance();

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    resize.disconnect();
    related.destroy();
    heat.destroy();
  };
}
