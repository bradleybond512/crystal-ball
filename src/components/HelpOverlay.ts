/**
 * HelpOverlay — ⌘/ keyboard shortcut reference card.
 *
 * Reads bindings from a `ShortcutRegistry` so the card always reflects what's
 * actually wired (no separate static list to drift out of sync).
 */

import type { ShortcutRegistry, ShortcutBinding } from '@/services/keyboard/shortcut-registry';

function isAvailable(element: HTMLElement): boolean {
  if (!element.isConnected || element.closest('[hidden], [inert], [aria-hidden="true"], .closing')) return false;
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    const style = window.getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
  }
  return true;
}

function hasKeyboardOwner(helpVisible = false): boolean {
  const owners = document.querySelectorAll<HTMLElement>(
    '#unifiedSettingsModal.active, #savedPlaceModal.active, .setup-wizard-overlay, .cmdk-v2-overlay, '
    + '.library-overlay, .hs-focus--open, .hs-dossier--open, .analyst-hud, [role="dialog"][aria-labelledby="cb-welcome-title"]',
  );
  return [...owners].some(owner => {
    if (helpVisible && owner.matches('body.home-shell-active > .home-shell > .hs-focus.hs-focus--open')) return false;
    return isAvailable(owner);
  });
}

export class HelpOverlay {
  private overlay: HTMLElement;
  private card: HTMLElement;
  private closeButton: HTMLButtonElement;
  private body: HTMLElement;
  private opener: HTMLElement | null = null;
  private visible = false;
  private registry: ShortcutRegistry;

  constructor(registry: ShortcutRegistry) {
    this.registry = registry;
    this.overlay = document.createElement('div');
    this.overlay.className = 'help-overlay';
    this.overlay.hidden = true;
    this.overlay.tabIndex = -1;
    this.overlay.setAttribute('role', 'dialog');
    this.overlay.setAttribute('aria-label', 'Keyboard shortcuts');

    this.card = document.createElement('div');
    this.card.className = 'help-card';

    const header = document.createElement('div');
    header.className = 'help-header';
    const title = document.createElement('h2');
    title.textContent = 'Keyboard shortcuts';
    const close = document.createElement('button');
    this.closeButton = close;
    close.type = 'button';
    close.className = 'help-close';
    close.setAttribute('aria-label', 'Close');
    close.textContent = '×';
    close.addEventListener('click', () => this.hide());
    header.append(title, close);

    const body = document.createElement('div');
    this.body = body;
    body.className = 'help-body';
    body.tabIndex = 0;
    body.setAttribute('role', 'region');
    body.setAttribute('aria-label', 'Shortcut list');
    this.card.append(header, body);
    this.overlay.append(this.card);
    this.overlay.addEventListener('click', e => { if (e.target === this.overlay) this.hide(); });
  }

  private readonly onOverlayFocus = (e: FocusEvent): void => {
    if (e.target === this.overlay && this.visible && !hasKeyboardOwner(this.visible)) this.closeButton.focus({ preventScroll: true });
  };

  private readonly onOverlayKeyDown = (e: KeyboardEvent): void => {
    if (!this.visible || e.defaultPrevented || e.isComposing) return;
    const repeatClose = e.key === 'Enter' && e.repeat && e.target === this.closeButton;
    if (!repeatClose && e.key !== 'Escape' && e.key !== 'Tab') return;
    if (e.key === 'Tab' && (e.ctrlKey || e.metaKey || e.altKey)) return;
    if (hasKeyboardOwner(this.visible)) return;
    e.preventDefault();
    if (repeatClose) return;
    e.stopPropagation();
    if (e.key === 'Escape' && e.repeat) return;
    if (e.key === 'Escape') this.hide();
    else (document.activeElement === this.closeButton ? this.body : this.closeButton).focus({ preventScroll: true });
  };

  mount(parent: HTMLElement): void {
    this.overlay.addEventListener('focus', this.onOverlayFocus);
    this.overlay.addEventListener('keydown', this.onOverlayKeyDown);
    parent.append(this.overlay);
  }

  toggle(): void { if (this.visible) this.hide(); else this.show(); }

  show(): void {
    if (!this.overlay.isConnected || hasKeyboardOwner()) return;
    const opening = !this.visible;
    if (opening && document.activeElement instanceof HTMLElement) this.opener = document.activeElement;
    this.visible = true;
    this.overlay.hidden = false;
    this.renderBody();
    if (opening) this.closeButton.focus({ preventScroll: true });
  }

  hide(): void {
    const opener = this.opener;
    this.opener = null;
    const active = document.activeElement;
    this.visible = false;
    this.overlay.hidden = true;
    if (opener && (this.overlay.contains(active) || active === document.body)
      && isAvailable(opener) && !opener.matches(':disabled') && !hasKeyboardOwner()) {
      opener.focus({ preventScroll: true });
    }
  }

  destroy(): void {
    this.hide();
    this.overlay.removeEventListener('focus', this.onOverlayFocus);
    this.overlay.removeEventListener('keydown', this.onOverlayKeyDown);
    this.overlay.remove();
  }

  private renderBody(): void {
    const body = this.body;
    body.replaceChildren();
    const groups = new Map<string, ShortcutBinding[]>();
    for (const b of this.registry.list()) {
      const arr = groups.get(b.group) ?? [];
      arr.push(b);
      groups.set(b.group, arr);
    }
    // Stable group order: Navigation, Panels, Actions, …
    const groupOrder = ['Navigation', 'Panels', 'Actions', 'Help'];
    const sortedGroups = [...groups.entries()].sort(([a], [b]) => {
      const ai = groupOrder.indexOf(a);
      const bi = groupOrder.indexOf(b);
      if (ai !== -1 && bi !== -1) return ai - bi;
      if (ai !== -1) return -1;
      if (bi !== -1) return 1;
      return a.localeCompare(b);
    });
    for (const [group, bindings] of sortedGroups) {
      const section = document.createElement('div');
      section.className = 'help-section';
      const heading = document.createElement('h3');
      heading.className = 'help-section-title';
      heading.textContent = group;
      section.append(heading);
      const list = document.createElement('ul');
      list.className = 'help-list';
      const sortedBindings = [...bindings].sort((x, y) => x.label.localeCompare(y.label));
      for (const b of sortedBindings) {
        const li = document.createElement('li');
        li.className = 'help-row';
        const lbl = document.createElement('span');
        lbl.className = 'help-label';
        lbl.textContent = b.label;
        const kbd = document.createElement('kbd');
        kbd.className = 'help-kbd';
        kbd.textContent = b.display;
        li.append(lbl, kbd);
        list.append(li);
      }
      section.append(list);
      body.append(section);
    }
    if (groups.size === 0) {
      const empty = document.createElement('p');
      empty.className = 'help-empty';
      empty.textContent = 'No shortcuts registered.';
      body.append(empty);
    }
  }
}
