# UX-069 hosted draft publication

[PR #1962](https://github.com/bradleybond512/crystal-ball/pull/1962) tests the
publication workflow merged in [#1925](https://github.com/bradleybond512/crystal-ball/pull/1925).
The workflow file matches the reviewed version at `0595ab640c`.

## Observation protocol

On December 15 at 22:51 UTC, the PR was open as a draft targeting main.
Auto-merge was off. The initial head was `361eb19faa17`.
The exact UTF-8 body returned by GitHub, without an added newline, had SHA-256
`99726e5bf8aaf328e5c238bf85f2de3317bd5c166e72f4c507f80fe646543253`.

Keep the PR in draft through the next push and both publication jobs.
Match the logged notice to the new commit. Compare the PR state, body and
branch protection again before any ready transition or protected closeout.
The seven required checks are actionlint, cross-agent-review, integrity-checks,
release-doctor, secret-scan, targeted-tests and typecheck. Each is bound to
GitHub App 15368 with strict base synchronization enabled.
