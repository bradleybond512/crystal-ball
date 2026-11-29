# Bounded UX-040 cyclone source correction

The November 29, 2026 corrective design is approved for existing PR #1888.
This is High Assurance provider/consumer work. Broader UX-040, advisory-age and
nonempty live-schema acceptance remain open. Releases and deployment stay paused.

## Confirmed defect and approved boundary

An actual adapter-to-preparedness replay of the earlier draft retained a
category-5 observation after 24 hours of acquisition failure. The panel described
stale coverage, but downstream summaries and saved-place advice still treated
the retained row as current and emitted urgent advice with a new context time.
The correction separates display history from observations passed to those consumers.

One atomic snapshot carries current rows, retained rows, the supported NHC
outcome, its last successful retrieval time, and the attempt time. Failed NHC
acquisition returns no current rows; last-good rows remain available only as
history. Successful empty acquisition clears previous NHC rows. The existing
array-returning service exposes current rows only. Five-minute post-settlement
caching and request coalescing remain; failures and cache hits do not renew the
last successful retrieval time or advisory timestamps.

The loader passes only current rows to preparedness. Unexpected rejected
cyclone requests clear that part of context rather than reuse its old value;
buoy and reconnaissance handling is unchanged. The panel labels history as
current status unconfirmed, preserves timestamps, and does not count historical
rows as active. Completed globe refreshes rebuild cyclone entities alongside
tracks and cones, including clearing them when current rows are empty.

## Trust and live evidence

The November 29 live NHC body was `activeStorms: []`. JTWC returned an absence
bulletin and a regional index, not storm observations. The current JTWC endpoint
remains unavailable as an observation source: neither a parseable index nor an
empty RSS body establishes authoritative absence. Global coverage stays incomplete.

Current means the latest successful supported acquisition, not proven advisory
publication age. These probes do not qualify nonempty NHC mapping. Parser,
coordinate/time admission, new age thresholds, continuous globe refresh, offline
context aging, severity/distance rules and notification changes are outside this
correction. No complete global-health or current-advice guarantee is claimed.

## Validation and rollback

Integration validation is in progress. The expanded tests execute actual
adapter, loader, preparedness, panel and globe code with fixture transports and
clocks. Required cases include warm failure, cold failure, successful empty,
recovery, cache/coalescing, preserved timestamps, rejected loader requests,
unchanged unrelated weather advice, and removal of old map entities/tracks/cones.

The provider implementation replay already changed the demonstrated warm-failure
result from urgent advice to no cyclone-driven urgent advice, while preserving
one historical row. This focused result does not replace the full providers gate,
mutations, type checks, integrated build or independent review. Final exact-source
results will be recorded in the validation report and PR. No real user alert or
profile data is used by the fixtures.

No persistence migration is introduced. Reverting the correction would restore
the demonstrated draft defect; an unsuccessful qualification therefore keeps the
PR unmerged. Retain the installed application and existing source holds.

## Earlier source and claim history

The original source-status draft classified JTWC as unsupported and retained NHC
rows on failure. Its older preparation notes and counts below describe historical
checkpoints, not current validation of this consumer correction.

## Draft-claim checkpoint — 2026-11-08 23:47 UTC

This bounded panel/source-outcome repair continues UX-040. The tracker correction
is late: signed local implementation `11c5278051c9fc6fd4e1459d1be04b8aaaca9597`
preceded the actual draft claim #1888, verified at this checkpoint with auto-merge
disabled. No preimplementation reservation is implied. Prior #1841 news/status evidence and
the HIGH ASSURANCE umbrella remain intact, with broader UX-040 acceptance open.

At this dated checkpoint, nine intended RED assertions, nine-case GREEN,
expanded twelve-case GREEN and normal signed source hooks passed. The earlier
pending-stage paragraphs above describe their historical preparation state,
not current failures. Production and test bytes are unchanged by this correction.
Full providers-alias execution, thirteen real assertion mutants plus one private
runner-coverage check, aggregate/build/bundle/lints and genuine exact-source Sonnet
review/hosted checks were pending. Subsequent exact-source results belong in #1888
and its immutable review/QA receipts; this paragraph preserves the claim-time
state rather than asserting a permanent delivery status. No browser, native or
live-provider execution is claimed. Coordinate/time and valid-track B work remains
separate; overall UX-040 stays MONITOR with broader acceptance open.
