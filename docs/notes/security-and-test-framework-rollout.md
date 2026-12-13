# Security and test-tooling rollout plan

Decisions agreed on 2026-12-13. Planning baseline is remote `dev` commit `5ca293c503fb991960d1461adce808622610d433`. The standalone test-framework lockfile has been removed in the planning worktree after checking for repository consumers and passing a root `npm ci --dry-run`. First land `codex/zod-4-security` to clear the blocking Zod advisory without an exception. The remaining work is split between `codex/production-security-advisories` and `codex/security-test-framework`. The release checks below still apply.

## First production patch

Keep the production patch and test-tooling update independently mergeable. The production patch can ship ahead of the rate-limiter fix.

| Component | Baseline | Target |
|---|---|---|
| Next.js | `16.2.4` | `16.5.1` |
| Fastify | `5.8.5` | `5.12.9` |
| Node.js | `24.13.0` CI and local pin | `24.24.0` on Node 24 |
| `@modelcontextprotocol/sdk` | `1.29.0` | `1.32.2` |

Configure `McpServer.maxToolInputElements` alongside the SDK upgrade. Size it against the largest supported tool input and verify that normal calls succeed and oversized inputs are rejected. Resolve and re-audit the runtime dependency graph, including affected transitives. Clear the high and critical findings targeted by the patch and introduce no new high or critical findings. Apply the exception policy below to residual findings.

Use the existing test tooling to validate this change. Run the applicable repo checks below, with particular attention to API auth, request handling, MCP authorization, and the standalone web build.

Before rollout, verify the exact Node image digest and actual Node runtime version in the release artifacts. Deploy the exact production candidate API image to dev. The web builds may differ by environment because the browser API URL is embedded at build time. Build dev and production web images from the same commit, lockfile, and pinned base image.

On deployed dev, verify browser OAuth sign-in, an existing MCP connection calling a read-only tool, and fresh MCP authorization followed by revocation of that test connection. Pause production rollout if any check fails. Record the tested API digest and the build inputs for both web images. Single-image web promotion and automated scanning of deployed image digests are separate follow-ups.

## Test-tooling update

Use the root npm workspace as the supported install path. Keep the standalone lockfile deletion with this change.

| Component | Baseline | Target |
|---|---|---|
| `@playwright/test` and its bundled Chromium | `1.58.2` | `1.66.0` and its matching Chromium |
| `vitest` and `@vitest/ui` | `4.0.18` | `4.1.12` |
| Vite | `7.3.2` | `7.3.8` on Vite 7 |
| `@faker-js/faker` | `10.4.0` | `10.6.0` |

Update Playwright consistently across workspace declarations and install its matching browser. Refresh Vite on the 7.x line and recheck the lockfile audit. The Vite 8 trial exposed JSX parsing failures in the web suite, so keep that migration separate from this update. Evaluate Vitest 5 separately. Verify the Playwright cookie-path change against the intended OAuth and demo fixture scopes.

The test-tooling change requires all three Playwright suites to pass with the new bundled Chromium. Run the web and API package tests under Vitest `4.1.12`.

```sh
npx playwright install chromium
npm run test:e2e:bypass:mem --prefix apps/web
npm run test:e2e:oauth:mem --prefix apps/web
npm run test:http --prefix apps/api
npm run test --prefix apps/web
npm run test --prefix apps/api
```

For complete repository validation, also run these checks. Use `npm run test:integration:full:container` instead of the host integration command when running inside a Linux container. The API package test suite and the managed Postgres suite are separate checks.

```sh
npx eslint .
npm run typecheck
npm run test:integration:full:host
```

## Production advisory check

Run the same blocking production dependency policy on pull requests and daily against `dev`. Evaluate individual advisory IDs. Fail on unexcepted high or critical production findings and on expired exceptions. Report high and critical findings confined to test and build tooling separately without blocking merges. Classify findings by where the dependency runs, since a test workspace can declare tooling as a regular dependency. Show findings with unknown deployment scope separately from confirmed production findings. Block unknown-scope high and critical findings until the dependency path is verified or a time-limited exception is approved. Retry registry failures within a fixed bound and report registry unavailability distinctly from policy failures.

On daily and maintainer-triggered runs against `dev`, apply the same audit and deduplication rules. Keep the Linear write credential out of all pull-request runs. Open or update one Linear issue per advisory ID for unexcepted high or critical findings, blocking unknown-scope findings, and expired exceptions. Include the dependency path, deployment scope, and GitHub Actions run link. Reuse the same issue on repeated failures. When a successful `dev` run verifies that an advisory has cleared, append the run link to the issue and mark the fix ready for review. The maintainer closes the issue. Approved exceptions keep their issues open. Keep registry outages in GitHub Actions only.

Require the following for each exception or extension. No advisory exception has been approved in this plan.

| Required field | Meaning |
|---|---|
| Advisory ID | The specific published advisory covered by the exception |
| Deployment impact | The affected image, dependency path, and relevant exposure or reachability evidence |
| Owner | The person accountable for remediation |
| Fix deadline | The date the exception expires |
| Approval | An explicit, recorded approval by repository maintainer `@kzokv` for each new exception or deadline extension |

## Local verification to date

- The production-style API and web images built successfully. Both ran Node `24.24.0`, and rebuilding the API after the tool-input budget change produced the same npm inventory. The API package suite passed with 2,543 tests and 641 skips. The focused MCP and OAuth integration run passed with 153 tests, including the input-budget regression. The managed Postgres suite passed with 1,571 tests and one skip on the combined production and Zod branch. Deployed dev smoke checks remain open.
- All nine advisory-policy and mocked Linear lifecycle tests passed. The image-backed audit found one blocking production advisory, [`GHSA-mrhx-c7xc-m3w5`](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5), in the API's Zod `3.25.76`. The maintainer chose to keep the release on hold until the separate Zod 4 fix clears this advisory. The local combined API and web image inventories passed the blocking advisory check with zero blockers, unknown-scope findings, or exceptions. The report contained 21 test and build findings.
- On the test-tooling branch, the API package suite passed under Vitest `4.1.12` with 2,542 tests and 641 skips. The Playwright API HTTP suite passed with 315 tests and two skips. The web Vitest suite passed with 1,422 tests and two skips. The framework’s own Vitest suite passed with 45 tests. Bypass E2E finished with 490 first-run passes, two tests that passed on retry, and 21 skips. OAuth E2E passed all 123 tests. Local browser verification used bundled Chromium 160.0.8195.19 with the disposable webpack disk cache disabled. The cache override was removed after verification. npm audit no longer flags the targeted Faker, Vitest, or Vite entries in this worktree.
- The separate Zod worktree resolves Zod `4.6.7` as its only Zod installation. Its npm advisory scan no longer flags Zod. The migration preserves omitted fields in draft edits, accepted timestamp spellings, the MCP tool catalog summary, and the repair-target validation error. The combined Zod 4 and SDK upgrade passed six targeted test files with 186 passes and 88 skips. The independent Zod worktree passed workspace typechecking, 2,545 API tests with 641 skips, and 1,570 managed Postgres tests with one skip. After the environment setup migration, all 175 config tests passed and non-interactive setup generated all four targets in an isolated directory. A final rerun of the MCP name-first suite with the original SDK passed all 10 tests.
- GitHub does not currently require a status check on `dev`. Before relying on the workflow as a merge gate, register its status check in branch protection or a ruleset and configure the protected environment for Linear writes.

## Urgent rate-limiter follow-up

Use shared Redis quotas with expiring counters. Derive authenticated quotas from the verified caller and share them across that user's browser sessions and connectors. Charge the caller even when operating on a shared portfolio. Use trusted ingress information for anonymous quotas and stable route templates in quota keys. Keep local fallback storage bounded.

If Redis is unavailable, return `503` for credential issuance and portfolio writes. Use bounded local quotas for read-only operations. Classify MCP operations by tool effect, since reads and writes can both arrive over HTTP `POST`. Verify quota sharing across sessions and connectors, quota isolation between collaborators, expiry, and the outage behavior for each operation class.

## Other independently tracked follow-ups

- Preserve dynamic MCP OAuth discovery. Allow only globally routable addresses for metadata and JWKS fetches and connect to the validated address. Verify address classification for both fetch paths.
- Implement the [browser-session and MCP compatibility ADR](../003-adr/0003-browser-session-origin-and-mcp-compatibility.md). Verify a fresh browser sign-in, rejection of legacy cookies, existing MCP connections, and fresh MCP authorizations. Prepare and exercise rollback with the host-only cookie requirement and stable MCP identifiers intact.
- Upgrade Zod to `4.6.7` first and `csv-parse` to `7.0.3` in a separate change. Verify API request and error behavior and MCP tool-schema compatibility for Zod. Validate CSV parsing against the ASX importer fixtures.
- Move the browser API configuration out of the web build so one web image can be promoted across environments. Add automated scanning of the exact deployed image digests separately from the initial patch.
