/**
 * NotificationStack — single fixed-position column that owns all secondary
 * banners (staleness, offline, triage). Children render in priority order and
 * push each other down naturally. A ResizeObserver publishes the live height
 * as --notification-stack-h on :root so every content area shifts correctly
 * without manual class arithmetic.
 *
 * Z-index hierarchy:
 *   EEW bar          z: 9000  (unchanged — macOS window-chrome stand-in)
 *   NotificationStack z: 9001  (sits immediately below EEW bar)
 *
 * No child needs its own position:fixed — they flow as flex rows.
 */

const STACK_ID = 'cb-notification-stack';
const CSS_VAR = '--notification-stack-h';

export class NotificationStack {
  readonly element: HTMLDivElement;
  private ro: ResizeObserver | null = null;

  constructor() {
    const el = document.createElement('div');
    el.id = STACK_ID;
    el.className = 'alert-shelf';
    Object.assign(el.style, {
      position: 'fixed',
      top: 'var(--below-eew)',
      left: '0',
      right: '0',
      zIndex: '9001',
      display: 'flex',
      flexDirection: 'column',
      maxHeight: 'calc((100dvh - var(--below-eew)) * 0.4)',
      overflowY: 'auto',
      overscrollBehavior: 'contain',
      pointerEvents: 'none', // individual children re-enable as needed
    });
    this.element = el;
  }

  mount(parent: HTMLElement = document.body): void {
    if (this.element.parentElement === parent && this.ro) return;
    parent.append(this.element);
    this.ro?.disconnect();
    this.ro = new ResizeObserver(() => {
      this.revealFocusedControl();
      document.documentElement.style.setProperty(
        CSS_VAR,
        `${this.element.offsetHeight}px`,
      );
    });
    this.ro.observe(this.element);
    // Publish initial height synchronously.
    document.documentElement.style.setProperty(CSS_VAR, '0px');
  }

  private revealFocusedControl(): void {
    const active = document.activeElement;
    if (!active || active === this.element || !this.element.contains(active)) return;
    const control = active.getBoundingClientRect();
    if (!control.width || !control.height || getComputedStyle(active).visibility !== 'visible') return;
    const shelf = this.element.getBoundingClientRect();
    if (control.height > shelf.height) return;
    if (control.top < shelf.top) this.element.scrollTop += Math.floor(control.top - shelf.top);
    else if (control.bottom > shelf.bottom) this.element.scrollTop += Math.ceil(control.bottom - shelf.bottom);
  }

  destroy(): void {
    this.ro?.disconnect();
    this.ro = null;
    this.element.remove();
    document.documentElement.style.removeProperty(CSS_VAR);
  }
}

export const notificationStack = new NotificationStack();
