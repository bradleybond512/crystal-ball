interface LibraryHandle {
  toggle(): void;
  destroy(): void;
}
type LibraryFactory = () => LibraryHandle;

/** The hidden catalog costs no startup download or mount. Open it only on an
 * explicit request, and never let a late load steal focus after cancellation. */
export class LazyLibrary {
  private factory?: LibraryFactory;
  private handle?: LibraryHandle;
  private pending = false;
  private loading = false;
  private destroyed = false;
  private origin: Element | null = null;

  constructor(
    private readonly document: Document,
    private readonly load: () => Promise<LibraryFactory>,
    private readonly setPending: (pending: boolean) => void,
    private readonly reportFailure: () => void,
  ) {}

  private readonly onEscape = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || event.defaultPrevented || !this.pending) return;
    if (this.origin !== this.document.activeElement) { this.cancel(); return; }
    event.preventDefault();
    if (event.repeat) { event.stopPropagation(); return; }
    this.cancel();
  };

  private cancel(): void {
    if (!this.pending) return;
    this.pending = false;
    this.origin = null;
    this.document.removeEventListener('keydown', this.onEscape, true);
    this.setPending(false);
  }

  private openPending(): void {
    if (!this.pending || !this.factory || this.destroyed) return;
    const current = this.origin === this.document.activeElement;
    this.cancel();
    if (!current) return;
    try {
      this.handle = this.factory();
      this.handle.toggle();
    } catch {
      this.handle?.destroy();
      this.handle = undefined;
      this.reportFailure();
    }
  }

  toggle(): void {
    if (this.destroyed) return;
    if (this.handle) { this.handle.toggle(); return; }
    if (this.pending) { this.cancel(); return; }
    this.pending = true;
    this.origin = this.document.activeElement;
    this.document.addEventListener('keydown', this.onEscape, true);
    this.setPending(true);
    if (this.factory) { this.openPending(); return; }
    if (this.loading) return;
    this.loading = true;
    void Promise.resolve().then(this.load).then(factory => {
      this.loading = false;
      if (this.destroyed) return;
      this.factory = factory;
      this.openPending();
    }).catch(() => {
      this.loading = false;
      const current = this.pending && !this.destroyed && this.origin === this.document.activeElement;
      this.cancel();
      if (current) this.reportFailure();
    });
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.cancel();
    this.handle?.destroy();
    this.handle = undefined;
    this.factory = undefined;
  }
}
