# ACC-506 offline spatial-decay fixture

Scope: first offline slice only. The two synthetic rows below exercise the real
edge-confidence scorer with explicit candidate decay. The production call
remains at 400 km; neither entry point needs a store read. There is no registry,
apply path, live data, new factor, or production accuracy claim.

Both pairs use a 60-minute window and neutral reliability and regime. The
positive pair has a 420,000 ms gap, 250 km distance and one shared entity. The
negative pair has a 180,000 ms gap, 375 km distance and no shared entities.
A candidate must preserve the positive and reject the negative at a 0.5
threshold. The 300–600 km input range bounds the experiment; it does not
classify its endpoints as acceptable candidates.

| Decay (km) | Positive score | Negative score | Fixture verdict |
| ---: | ---: | ---: | --- |
| 300 | 0.4891 | 0.4665 | Reject: positive missed |
| 350 | 0.5144 | 0.4665 | Pass |
| 400 | 0.5574 | 0.4665 | Pass: fixed baseline |
| 450 | 0.5933 | 0.4665 | Pass |
| 600 | 0.6724 | 0.5207 | Reject: negative admitted |

## Verification

- Focused fixture: `node --import tsx --test src/services/correlation/__tests__/edge-confidence-offline.test.mts`: first red 0 pass / 6 fail because the offline entry point did not exist; final 6 pass / 0 fail.
- `npm run test:acc505`: 23 pass / 0 fail. `npm run test:correlation`: 482 pass / 0 fail. `npm run test:algorithms`: 308 pass / 0 fail. `npm run test:roadmap-controller`: 135 pass / 0 fail.
- `npm run bench:correlation`: PASS within tolerance of the committed synthetic baseline.
- Side by side with canonical main `3fefd5be`: 1,176 deterministic combinations yielded identical JSON (scores, factors, explanations) for both the live and the offline 400 km calls.
- Isolated store fixture reads back a 600 km value from the real tunable store before exercising both score paths. The offline call uses its explicit candidate, the live result stays byte-identical, and the read counter detects any tuning lookup.

## Mutation proof

Each mutation to `src/services/correlation/edge-confidence.ts` was confirmed
by a nonempty diff, tested separately in the isolated clone, and restored.

| Mutation | Focused pass / fail | Assertion that detects it |
| --- | --- | --- |
| Ignore explicit candidate and use 400 km | 2 / 4 | Both excursions, adjacent candidates, and isolated 600 km evaluation |
| Remove candidate range and finite check | 5 / 1 | Invalid or out-of-range candidate must throw |
| Read stored candidate in live wrapper | 5 / 1 | Live serialization changes under a stored 600 km candidate |

Restored source SHA-256:
`9705140a01873b1eba7687054ef38309c23f675c8d1ca99bbc201c07b00a191b`.
The focused tests returned to 6 pass / 0 fail in the clean clone.

Revert the draft's source/test commits to remove the seam and fixture; nothing
is persisted. The remaining tunables, chronological evaluation against
settled outcomes, and any production registration or promotion remain out of
scope. No installed app verification was needed for this offline-only slice.
