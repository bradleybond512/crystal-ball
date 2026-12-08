# UX-080: Keep Related clear of Entity Heat

[Draft #1952](https://github.com/bradleybond512/crystal-ball/pull/1952)
keeps the two independently layered rails as siblings. Entity Heat comes first
in DOM order. Related measures the visible Entity Heat height before adding a
4 px clearance, and explicit hidden rules remove hidden rails from layout and
hit-testing. The layout owner disposes the observer, the Entity Heat timer
and subscription, and Related's event handlers and dismiss timer.

Close or timeout restores focus only if Related held focus and its original
entity button still exists and is visible. A pointer-only Entity Heat control
on main is unchanged. Following a Related panel action preserves the existing
panel navigation instead of forcing focus back to the rail. Closing Related
does not change alert, ranking, or filter payloads.

## Main-based browser evidence

The focused Chromium and WebKit fixture mounts the actual rail owner and
components under nonce-restricted styles with network requests blocked. It
exercises 390 px and 1280 px, resizing, triage hide/resume, normal non-forced
clicks, Related drill-through, and three dispose/remount cycles. The browser
step runs in Accessibility after Chromium provisioning, not in browserless
targeted CI.

Commands:

- Chromium: `npm run test:related-rails`
- WebKit: `npx playwright test --config playwright.related-rails.config.mjs --project=webkit`
- Routing: `npm run test:e2e:ci-wiring`

The Chromium and WebKit runs each passed all three cases. Three independent
mutations, each applied with a nonempty diff and restored to the same
checksums, proved this coverage detects regressions:

| Mutation | Chromium result | Detection |
|---|---|---|
| Remove measured clearance | 1 passed, 2 failed | Gap below Entity Heat is insufficient at both widths |
| Remove semantic hidden rules | 1 passed, 2 failed | Initially hidden Related remains visible at both widths |
| Keep Related's document listeners on disposal | 2 passed, 1 failed | Destroyed rail still consumes events |

## Limits and rollback

Combined validation can exercise focus return with the separately tracked
UX-079 native entity buttons; this branch does not import that draft. Browser
fixtures do not certify installed Tauri/WebKit or VoiceOver behavior. In an
authorized local test profile, verify both rails at narrow and wide window
sizes, including keyboard activation, closure, a fresh pointer action, and
triage suppression. Reverting this isolated PR requires no data migration.
