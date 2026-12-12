# Ticker capital reduction history

**Status** — Design accepted on December 12, 2026.

## Agreed scope

Show portfolio-scoped capital reduction history on the ticker page. A registered event becomes eligible for display once conversion has taken effect if the selected portfolio held shares immediately beforehand. Account posting is independent of visibility. Use the total across the portfolio's brokerage accounts at that point, including any eligible position that the portfolio later closed. A portfolio that first acquired shares after conversion or sold its entire position before conversion does not see that event.

Each visible event shows the total pre-conversion shares and the old shares' last unadjusted closing price with its trading date. The share count is measured at conversion, and the price is dated to the last trading session of the old shares.

If Vakwen cannot verify the last old-share close, keep the event and share count visible and display **Closing price unavailable**. Only show a price and trading date when the last old-share close is verified.

Place a **Capital reduction history** card directly below the price chart on the ticker Overview. Show one row per eligible event, newest conversion first. Display the card when the selected portfolio has eligible history, without requiring the user to open the account workflow.

Use the latest registered announcement version for each event. When corrected terms are registered, recalculate the event's eligibility, pre-conversion share count, and old-share close from those terms. Existing account postings retain their original announcement version until explicitly amended.

## Acceptance examples

| Scenario | Expected result |
| --- | --- |
| A registered conversion took effect. Two accounts had 10,000 and 5,000 shares immediately beforehand, and neither account has posted the conversion. | One row shows 15,000 shares and the verified old-share close and trading date. |
| All shares were sold before conversion, or the first acquisition occurred after conversion. | The event does not appear. |
| The portfolio still held shares immediately before conversion and sold the remaining position later. | The event remains visible with the historical share count. |
| The event qualifies but the last unadjusted old-share close cannot be verified. | The event and share count remain visible with **Closing price unavailable**. |
| The latest announcement changes the conversion date after an account has posted. | Reevaluate the single event row using the corrected date and terms. The existing account posting retains its original version until explicitly amended. |

## Implementation preflight

- Verified that GitHub `dev` and local `origin/dev` pointed to `a110801bed2e22a557272b92700e25931c5eb1a6`. The approved implementation worktree started clean on `codex/capital-reduction-history` at that commit. The original research checkout had 72 changed or untracked entries.
- The approved design above governs scope. The ticker Overview's existing card, date, number, and localization patterns guide the implementation.
- This delivery stays local and uncommitted under the requested waiver path.

## Implementation checklist

- [x] Verify portfolio isolation, conversion-time eligibility, and brokerage share totals even when conversion has not been posted. API cases cover personal and active-share contexts, two accounts, a later liquidation, and the effective-time boundary.
- [x] Verify the exact unadjusted old-share close and trading date. API cases cover confirmed calendar closures, missing bars, and indicative price sources.
- [x] Verify corrected terms, one row per event, newest conversion first, and preservation of pinned postings. If the corrected boundary moves across another already-posted conversion, that conversion's confirmed delivered position supplies the share basis for subsequent activity.
- [x] Place the localized history card below the Overview chart. The [ticker layout](../../apps/web/app/tickers/%5Bticker%5D/TickerHistoryClient.tsx) shows the chart and history together, and the [desktop and narrow-width browser cases](../../apps/web/tests/e2e/specs/capital-reduction-history-aaa.spec.ts) passed on the first successful browser run.
- [x] Verify the browser card updates in place after an announcement correction. The desktop case checked that the same card element showed the updated price availability.
- [x] Cross-check the diff against the accepted scope. The ticker card is read-only, account posting records retain their versions, and MCP tool contracts and database schemas are unchanged.
- [x] Complete managed Postgres validation. The fresh run passed 1,597 tests across 133 files, with 1 skip.

## Verification evidence

- Focused web unit regression passed 50 tests across the capital reduction service and ticker client files.
- The first Playwright attempt stopped at server startup because the sandbox denied listening on port 4445 (`EPERM`). The authorized rerun started the local servers and passed both feature cases at 1440 × 960 and 375 × 667, including the Traditional Chinese copy and missing-price state at narrow width. Both also passed within the dev-bypass regression run after the review fixes.
- The dev-bypass regression run encountered connection errors while the watched API restarted during final code edits. The transactions breadcrumb and pending dependent-capital-reduction cases passed on retry. The holdings selection persistence case read Dashboard holdings before the saved empty selection appeared and passed on retry. Final dev-bypass totals were 489 passed, 3 flaky, and 21 skipped. All four tests in a targeted rerun of the affected cases passed with retries disabled.
- The final history integration suite passed all 19 cases, including date-only journal times, inconsistent announcement dates, malformed requests, and optional price lookup failure. An earlier focused run passed 37 tests across history, applicability, lifecycle, and MCP. The API HTTP suite passed 316 tests with 2 skipped. See [the API history integration tests](../../apps/api/test/integration/capitalReductionHistory.integration.test.ts).
- The web package's two Vitest runs passed 757 and 712 tests with one skip each. After adding a service assertion, the service suite passed all 8 tests.
- The OAuth Playwright regression passed all 123 tests in a temporary source copy using separate local ports.
- Root ESLint and typecheck both exited 0 after the final code changes. ESLint reported 46 warnings in existing specs.
- The first API package run failed when the sandbox denied 21 SSE listener binds. The authorized rerun passed 2,880 tests with 648 skipped. The final history cases were checked separately after that run started. The first managed run, started while the implementation was changing, reported 1,591 passed, 6 failures in the history suite, and 1 skip. The fresh run from the final worktree passed 1,597 tests across 133 files, including all 19 history cases, with 1 skip.
