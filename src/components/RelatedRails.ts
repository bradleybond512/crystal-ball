import { EntityHeatRail } from './EntityHeatRail';
import { RelatedStrip } from './RelatedStrip';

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
  const resize = new ResizeObserver(syncClearance);
  resize.observe(entity, { box: 'border-box' });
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
