# UX-034: Just In rail and measured warning shelf

Baseline: `macos/main` `3fefd5be6f3679c6784f7653c5a1a40b8d1db4b0`.
First code checkpoint: `15d70c65998f68c7d212c67698ef96687d80694b`.
Scope: one offline Chromium regression and one desktop CSS correction. UX-034
remains MONITOR; full rail inventory and installed macOS/WebKit acceptance are
open. No PR was published, and no application was installed.

The new test in `e2e/alert-chrome-layout.spec.ts` loads the real desktop layout
builder, `NotificationStack`, and `main.css`. It gives the shelf 20 and then one
synthetic warning, in expanded and collapsed sidebar states, with a sticky
summary button and Just In row. It waits for `--notification-stack-h` to match
the rendered shelf, checks the summary and rail geometry, and clicks both
controls. Only local fixture requests are allowed.

Before correction, at 20 warnings the shelf ended at 234.390625 px, the Just In
rail started at 230 px, and the summary ended at 264 px; the summary button
failed pointer hit-testing. `src/styles/main.css` now computes the desktop rail
top from the body-scoped toolbar offset and live shelf height, and adds the
30 px summary strip height only when that strip is visible. After correction the
rail starts at 272 px for 20 warnings and 130 px for one; both controls receive
four clicks across the four states. The existing Just In test without a summary
remains in the same passing file.

The real SummaryStrip disables itself with inline `display: none`. A second
red-before-fix case proved that the initial selector still held a 29.609375 px
blank gap when hidden: shelf bottom 234.390625 px, rail top 272 px, summary
height 0. Narrowing the selector made the rail start at 242 px and its row
remained clickable. The focused case changed from **0 pass / 1 fail** to
**1 pass / 0 fail**. Logs: `/tmp/ux034-hidden-summary-red.log` and
`/tmp/ux034-hidden-summary-green.log`.

Commands (each exited 0): full alert-chrome Playwright on port 4198 with
`--trace off --timeout 15000`; `npm run test:warning-stack-layout`;
`npm run test:summary-strip-layout`; `npm run typecheck:all`; and
`bash scripts/agentic-validate.sh --tests 'test:warning-stack-layout test:summary-strip-layout'`.
Selected literal output:

```text
  4 passed (4.0s)
PASS native-style expanded
PASS native-style wide expanded
PASS native-style collapsed
RESULT 5 pass / 0 fail
PASS summary remains adjacent to stack at deep scroll
PASS native-style ordinary row grow follows shelf without incidental triggers
RESULT 23 pass / 0 fail
> tsc --noEmit && tsc --noEmit -p tsconfig.api.json
Agentic validation gate passed.
```

Detecting mutation: from clean commit `15d70c6599`, the SHA256 of
`src/styles/main.css` was
`c392d2d9ddd7e55c6625a570cd41daa6deb0e7732f1122806850db3e848295ac`.
Reverting only the two desktop Just In rules produced a confirmed 580-byte
diff (`/tmp/ux034-mutation-applied.diff`). The focused Playwright test went
from **1 pass / 0 fail** to **0 pass / 1 fail**: rail top 230 px against required
minimum 263 px. Restoring the rules recovered the same SHA256 and empty Git
status; the focused test reran **1 pass / 0 fail**. Logs are
`/tmp/ux034-mutation-red.log` and `/tmp/ux034-mutation-green.log`.

The test does not establish native WebKit behavior or complete the wider
top-rail inventory. Manual acceptance still needs the installed Mac app with
real top-rail states. Rollback is reverting the two-file code commit; no data
migration or persistent setting changed. Proposed draft PR: “UX-034: keep Just
In clear of the measured summary,” with this evidence and MONITOR status.
