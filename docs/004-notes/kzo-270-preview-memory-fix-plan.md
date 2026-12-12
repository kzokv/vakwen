# KZO-270 capital reduction preview memory fix

## Problem

Preview prepares one account and ticker but loads the global instrument and dividend catalogs into replay. An isolated Postgres reproduction with dev-sized catalogs measured 44 full-catalog clones in one Preview. The low-heap reproduction crashed during `StructuredClone`. Confirm uses the same preparation path.

## Agreed scope

- Fix the shared capital reduction Preview and Confirm path together. Both operations use the same replay preparation, so a preview must lead to a confirmation path that can process the same data within the dev memory limit.
- Track `get_holdings` and repeated snapshot repairs separately.
- Preserve the accounting contract in [Cash capital reduction with independent reconciliation](../003-adr/0002-capital-reduction-posting-before-reconciliation.md), including stale-preview protection, atomic writes, and historical replay.

## Agreed confirmation write

Limit the simulation to the selected account, ticker, and market. Merge its calculated changes into the complete owner accounting state under the existing lock before passing it to the existing atomic writer. That writer expects complete accounting state, so supplying only the simulated slice could remove unrelated records.

Keep the existing writer if Preview and Confirm pass under the current 512 MiB dev container limit. If Confirm still exceeds the limit after the replay fix, include a scoped writer in KZO-270 before closing the issue.

## Agreed stale-preview behavior

Retain the existing portfolio-wide accounting digest, authorization recheck, expiry, and idempotent confirmation behavior. Restricting the replay inputs does not narrow the scope of the stale-preview check. An unrelated trade that invalidates a preview today will continue to invalidate it.

## Implementation sequence

1. Add a Postgres-backed reproduction through the normal MCP entry point. Use synthetic accounting data and dev-sized global catalogs. Verify that the test detects the pre-fix failure under the dev memory limit.
2. Split preview and confirmation preparation into policy and accounting checks, scoped replay inputs, and the replay result. Load market reference data for the selected account position and its dependencies. Retain the complete portfolio accounting inputs needed for the existing digest. Keep global catalogs out of replay and avoid cloning the complete store for simulated write steps.
3. Use the same preparation and replay rules for Preview and Confirm. Preview persists review metadata. Confirm reloads authoritative state under the existing lock, checks authorization and freshness, merges the replay result, and commits atomically. Preserve existing web and MCP contracts.
4. Run the required checks below. If Confirm remains above the memory limit, scope its persistence writes and repeat both checks. Verify that the commit and recovery behavior remain atomic before deployment.

## Required acceptance gate

- Run Preview and Confirm sequentially in the same API process against synthetic Postgres data with a dev-sized market catalog and the 512 MiB dev container limit. Assert that both complete and that the API process stays alive. Record peak memory and elapsed time.
- Verify the financial result and the behavior of stale previews, later sales, dependent reductions, and unrelated records with existing and targeted regression tests.
- After deployment, retest the real 3714 announcement through MCP Preview and verify it produces a calculation or a specific business blocker. Verify that no account reduction or settlement was posted during the retest.

## Implementation and verification record

The feature worktree starts from `95509d1f` with `7bcca8a0` as the verified `dev` base. The fix keeps authoritative portfolio accounting intact while loading market references for the selected ticker. Preview and Confirm use the same scoped replay. Confirm merges the replay changes back into the complete accounting state and uses the existing atomic writer.

- [x] Reproduce the failure through MCP against synthetic Postgres. The harness adds 33,947 instruments and 22,915 dividend events. On the original image, Preview reached the container's V8 heap limit and exited 139 after a fatal allocation error. Docker reported `OOMKilled=false`. Local log: `/private/tmp/kzo270-qa-baseline-red.log`.
- [x] Verify the focused accounting and MCP contracts. Four test files passed 49 tests, covering normal MCP calls, lifecycle operations, and dependent reductions. The two additional regressions passed: a Taiwanese reduction preserves the historical US sale and its allocation for the same symbol, and a trade in a different account invalidates a Preview even though the target account revision stays the same. Local logs: `/private/tmp/kzo270-scope-backend-focused-r2.log`, `/private/tmp/kzo270-scope-backend-regressions-r2.log`.
- [x] Verify the candidate under the 512 MiB cap. Preview returned in 157.34 ms and Confirm in 85.48 ms in the same API process. The test verified 1,626 whole shares, 76,255.08 remaining whole-share cost, a 13,738 outstanding repayment, and six unchanged unrelated rows. Snapshot generation reached `current`, the wallet recomputation event published, and the API health endpoint returned 200. Peak process RSS was 341,364 KiB, peak container memory was 292,405,248 bytes, and the harness took 9.79 s. It exited 0 without a shutdown warning. Local log: `/private/tmp/kzo270-qa-candidate-verified.log`.
- [x] Pass the focused managed Postgres regression check. Four files passed all 29 tests, including dependent reduction replay, atomic rollback and retry, and timestamp preservation. Local log: `/private/tmp/kzo270-fix-postgres-focused.log`.
- [x] Pass the focused bypass browser check. The initial sandbox denied the local service bind on port 4465 (`EPERM`). With loopback access, 47 Chromium cases passed without retries across desktop, mobile, and tablet, including zh-TW narrow-layout flows. The fix changes API behavior only, so visual feature revisions are outside this scope. Local logs: `/private/tmp/kzo270-fix-browser-bypass.log`, `/private/tmp/kzo270-fix-browser-bypass-authorized.log`.
- [x] Run repository lint. ESLint exited 0 with 46 warnings and zero errors. The final rerun initially scanned generated Playwright trace JavaScript. After archiving that report outside the worktree, `npx eslint .` again reported 46 warnings and zero errors. Local logs: `/private/tmp/kzo270-fix-full-eslint.log`, `/private/tmp/kzo270-fix-full-eslint-final.log`, `/private/tmp/kzo270-fix-full-eslint-final-clean.log`.
- [x] Pass the API HTTP suite. The focused check passed all three authenticated capital reduction cases. The full suite then passed 316 cases with two skips. Local logs: `/private/tmp/kzo270-fix-http.log`, `/private/tmp/kzo270-fix-http-full.log`.
- [x] Pass the OAuth browser suite. The full run passed 123 cases, including both scoped capital reduction flows. A traced owner rerun identified the browser 404s as `price_not_found` responses from the current-date market-price lookup for the synthetic ticker. The Preview and Confirm requests and the reopened history assertions passed. Local logs: `/private/tmp/kzo270-fix-browser-oauth-full.log`, `/private/tmp/kzo270-fix-browser-oauth-owner-trace.log`.
- [x] Pass repository typecheck. Typecheck passed again after the pagination test update. Local logs: `/private/tmp/kzo270-fix-typecheck.log`, `/private/tmp/kzo270-fix-typecheck-final.log`.
- [x] Pass the full API package suite. The initial sandboxed run encountered `EPERM` when tests tried to listen on `127.0.0.1`. The rerun with loopback access passed 2,760 tests with 560 conditional skips. Local logs: `/private/tmp/kzo270-scope-backend-full-api.log`, `/private/tmp/kzo270-fix-full-api-authorized.log`.
- [x] Pass the full web package suite. Both Vitest groups exited successfully with 1,416 tests passed and two conditional skips. Local log: `/private/tmp/kzo270-fix-full-web.log`.
- [x] Pass the full managed Postgres suite. All 130 files passed, with 1,389 tests passed and one skipped. Local log: `/private/tmp/kzo270-fix-postgres-full.log`.
- [x] Pass the full bypass browser suite on the final worktree. The rerun passed 476 cases with 20 skips and zero flaky tests. The holding and ticker dividend pagination regression passed on its first attempt. Local log: `/private/tmp/kzo270-fix-browser-bypass-final-full.log`.
- [ ] After deployment, run the real 3714 MCP Preview and verify that the retest created no account reduction or settlement. This check awaits deployment, which the implementation task excluded.

Code review checked account and market isolation, the full-owner stale-preview digest, and the existing atomic writer. The author fixed the later-sale market filter and dividend-market resolution findings before the final checks. The final QNAP check found dev on `95509d1f` with the original API container created on December 9, 2026, so the dev Preview retest remains pending.

The full bypass run exited 0 with 475 immediate passes, 20 skips, and one test that passed on retry. The dividend holding/ticker pagination test read zero posted rows after the API returned 200 and the URL changed. The failure snapshot showed the expected row after rendering caught up. Both page-two assertions now wait for the rendered row count. The first ten-run check with retries disabled had eight passes and two failures during fixture reset because the API refused loopback connections while a shared build was running. Both failures occurred before reaching the pagination assertions. After the build finished, the isolated rerun passed all ten repetitions with retries disabled. Evidence: `/private/tmp/kzo270-fix-browser-bypass-full.log`, `/private/tmp/kzo270-fix-pagination-burnin.log`, `/private/tmp/kzo270-fix-pagination-burnin-final.log`.

PR #308 was rebased onto `main` at `7175346a` with the KZO-270 commits. The port preserves the independent OAuth connector profile on `main`. Repository typecheck and all 71 focused MCP profile, capital reduction, and dividend service tests passed on the new base.

### Reproduce the memory check locally

Run from the feature worktree root with Docker available:

```sh
bash scripts/test-capital-reduction-memory.sh
```

The script builds the current API image, starts disposable Postgres and Redis containers, and runs the real MCP Preview and Confirm calls in the same API process with a 512 MiB memory limit. It reports timing, peak memory, generation status, and the container exit status. To test the original revision, pass the tag of an API image previously built from `95509d1f` as the script's first argument.
