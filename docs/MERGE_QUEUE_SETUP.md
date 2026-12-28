# GitHub Merge Queue — Setup & Operation

This guide describes an optional future GitHub native **merge queue** setup.
The current repository uses strict, up-to-date required checks and protected
PR closeout; native merge queue is not enabled. A native queue would build a
temporary branch that combines `main` + the queued PRs **in order**, runs the
required checks against the combined state, and only then integrates them.
Enabling it would require a separate owner-approved migration; no branch
protection or required-check changes are part of the current branch-update
workflow.

## What the workflows already do

Every workflow that produces a **required status check** now also triggers on
the `merge_group` event:

| Workflow | merge_group | Notes |
|---|---|---|
| `cross-agent-review.yml` | ✅ | Passes trivially in-queue — see below |
| `eslint.yml` | ✅ | |
| `lint.yml` | ✅ | PR-diff markdown step skipped in-queue (no `base_ref`) |
| `typecheck.yml` | ✅ | |
| `smoke.yml` | ✅ | |
| `sast.yml` | ✅ | |
| `secret-scan.yml` | ✅ | |
| `bundle-size.yml` | ✅ | Path filter only applies to the PR trigger |
| `security-audit.yml` | ✅ | |
| `release-integrity.yml` | ✅ | |
| `actionlint.yml` | ✅ | |

> **Why this matters:** a required status check that does **not** fire on
> `merge_group` will never report against the merge-group ref, so the queue
> entry waits for it forever and the queue stalls. Adding `merge_group` to a
> *non-required* workflow is harmless — it runs informationally and never
> blocks. So the trigger is added to every gating workflow regardless of which
> are marked required, which is the safe default.

### Cross-agent gate special case

The current cross-agent gate verifies a SHA-pinned verdict (or the separately
configured CI review path) on the PR before protected delivery. A
`merge_group` event has no individual PR head, so its existing special case
does not replace the PR-time gate. A future queue migration must preserve and
verify the individual PR review requirement; the branch updater does not
change the verifier, required checks or merge-group behavior.

## One-time admin setup (must be done in repo Settings)

The `merge_group` triggers above are inert until the queue is actually enabled
on `main`. The following is a future setup reference, not current operating
instructions. Change the branch-protection / ruleset settings only as part of
a separately approved and validated migration by the repository owner. Keep
the current strict up-to-date requirement and all required checks unchanged
outside that migration.

1. **Settings → Branches → Branch protection rules → `main`** (or **Settings →
   Rules → Rulesets** if you use rulesets).
2. Enable **Require merge queue**.
3. Under the merge queue settings:
   - **Merge method:** `Merge commit`. **The merge queue does not support
     rebase merges** — only *merge commit* and *squash*. This repo was
     historically rebase-only, so enabling the queue required turning on
     **Allow merge commits** in Settings → General → Pull Requests. Do not
     pick `Rebase` here: it is not a valid queue method and the ruleset API
     rejects it with an (unhelpfully blank) `Invalid rule 'merge_queue'` 422.
   - **Build concurrency:** start at `1` for strict serialization; raise later
     for throughput once it's proven stable.
   - **Only merge non-failing pull requests:** on.
4. Keep **Require status checks to pass** on, and confirm the required-check
   list matches the workflows above (the job *names*, e.g. `Cluster: typecheck`,
   `Smoke`, `Cross-agent review marker`, …).
5. **Turn OFF "Require branches to be up to date before merging."** The queue
   makes each entry up-to-date inside its temporary branch; leaving this on
   forces redundant manual rebases and defeats the point of the queue.

## Interaction with the existing auto-merge workflows

- **`auto-merge-agent-branches.yml`** — reports explicitly published PRs,
  applies branch labels and disables auto-merge for sensitive changes. It
  does not arm auto-merge automatically.
- **`auto-update-pr-branches.yml`** — on a push to `main`, updates eligible
  auto-merge-enabled, non-draft **non-agent** PRs as before. It does not
  call `updateBranch` for `claude/*`, `codex/*` or `copilot/*` heads.
  An automatic branch update creates a new tip beyond the exact code and
  receipt reviewed by the other agent, invalidating the cross-agent verdict.
  The workflow records preserved PR numbers in its step summary, not raw
  branch names or a claim that every listed PR is behind.

For a behind agent PR, preserve the original history, integrate the actual
current `main`, validate the exact candidate, obtain and record a fresh
independent review, and then use `bash scripts/pr-closeout.sh` once the
required checks pass. Do not force-push or copy a stale receipt. Sensitive
workflow/dependency changes still require the owner's scoped approval and
the existing protected owner closeout. GitHub's approval requirement for
workflow runs triggered by a bot branch update is not a reason to change
tokens, settings, or weaken checks.

A future native queue could make the automatic branch updater redundant,
but removing it or changing merge settings is a separate owner decision.

## How to use it day-to-day

With the current strict protection, get the PR green and independently
reviewed at its actual current head, and follow the protected closeout path
above. If a native queue is enabled in the future, GitHub can validate and
integrate queued PRs in order; that behavior is not active today.

## Rollback

Disable **Require merge queue** in the same Settings panel. The `merge_group`
triggers then simply never fire again — no workflow edits needed to revert.
