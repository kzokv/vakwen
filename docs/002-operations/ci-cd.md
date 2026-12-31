# CI/CD

GitHub Actions pipelines, deploy workflows, and validation scripts.

---

## Pipeline Overview

```mermaid
flowchart LR
  subgraph CI["CI Pipeline (every push/PR)"]
    LINT[lint]
    BUILD[build-and-typecheck]
    UNIT[unit-tests]
    INT[integration-tests]
    DEPLOY_VAL[deploy-config-validation]
    DOCKER_VAL[docker-build-validation]
  end

  subgraph DEPLOY["Deploy Workflows"]
    DEV_DEPLOY[deploy-dev.yml]
    PROD_DEPLOY[deploy.yml]
  end

  CI -->|CI passes on dev| DEV_DEPLOY
  CI -->|CI passes on main| PROD_DEPLOY
  PROD_DEPLOY -->|Verified success| PUBLISH[publish-release.yml]
```

---

## CI Pipeline

| Job | What it does | Depends on |
|-----|-------------|------------|
| `lint` | `npx eslint .` — full project lint | — |
| `build-and-typecheck` | Builds workspace libs, API, web; runs typecheck | — |
| `unit-tests` | `npm run test:unit --prefix apps/web` (vitest) | `build-and-typecheck` |
| `integration-tests` | `npm run test:integration:full:host --prefix apps/api` with isolated Postgres/Redis | `build-and-typecheck` |
| `deploy-config-validation` | Validates all compose files render with fixture env | `build-and-typecheck` |
| `docker-build-validation` | Builds all Docker images including migrate (`--profile migrate`) | `deploy-config-validation` |

### PR gate checks

| Check | Required? | Description |
|-------|-----------|-------------|
| `lint` | Yes | No ESLint errors |
| `build-and-typecheck` | Yes | All packages build and typecheck cleanly |
| `unit-tests` | Yes | All vitest unit tests pass |
| `integration-tests` | Yes | API integration tests pass with real Postgres/Redis |
| `deploy-config-validation` | Yes | Compose files render without errors |
| `docker-build-validation` | Yes | All Docker images build successfully |


### Production advisory check

Protect `dev` and `main` with the **Production advisory policy / Production advisory check** status from CI. Pull requests audit the merge candidate. Pushes to `dev` and `main` also run the policy so the CI-triggered deployments require a successful advisory check. The daily and maintainer-triggered runs load the workflow on the default branch and audit `dev`. The workflow needs to be present on the default branch before it can run on a schedule.

The check compares advisory ranges with lockfile instances, the runtime workspace graph, and npm package manifests from the API and web images. High and critical production or unknown-scope findings fail the check. Test and build findings are reported separately. A registry outage has a separate error and no Linear sync.

Record each exception in `scripts/security/advisory-exceptions.json` with `id`, `deploymentImpact`, `owner`, `deadline`, and `approvalCommentId`. The deadline is inclusive in UTC. Put the line `Approve npm advisory <id> through <YYYY-MM-DD>` in a repository GitHub issue or PR comment authored by `@kzokv`, and put the comment's numeric ID in the entry. A deadline extension needs a new approval.

Create the GitHub environment `production-advisory-linear` and restrict it to the repository's default branch. Store `LINEAR_ADVISORY_TOKEN` only as an environment secret. The credential needs issue read, creation, and editing in the designated team. Configure environment variables `LINEAR_ADVISORY_TEAM_ID`, `LINEAR_ADVISORY_OPEN_STATE_ID`, and `LINEAR_ADVISORY_REVIEW_STATE_ID`. Choose an open state and a review state that both keep the issue active. Pull request jobs use the read-only GitHub token and have no Linear credential.

---

## Deploy Workflows

### Branch-to-environment mapping

| Branch | Workflow | GitHub Environment | Trigger |
|--------|---------|-------------------|---------|
| `dev` | `deploy-dev.yml` | `dev` | Successful dev CI or manual dispatch |
| `main` | `deploy.yml` | `production` | Successful main push CI or manual dispatch with `ci_run`. Both require approval verification. |

### Promotion flow

```mermaid
flowchart LR
  A[Feature branch] -->|PR + merge| B[dev branch]
  B -->|CI passes or dispatch| C[Dev trigger]
  C -->|deploy-dev.yml| D[Dev environment]
  D -->|Validate| E[Merge dev → main]
  E -->|CI passes or retry| F[Verify exact CI and persist approval]
  F --> G[Production environment]
```

### Reusable deploy workflow

Both workflows use the same hardened pattern:

1. Pin the deployment SHA from the triggering event. For production, use the trusted verifier to check CI and the merged PR and persist approval before installing deployment credentials.
2. Install Cloudflare WARP client on the GitHub-hosted runner
3. Enroll runner into Zero Trust using a service token
4. Install SSH deploy key and pinned `known_hosts`
5. Verify remote deploy script, compose file, and env file exist
6. Capture remote Docker disk diagnostics before deploy
7. Run `deploy.sh` with the pinned SHA. Collect the migration and health receipt for production.
8. Capture remote Docker disk diagnostics after deploy when the deploy succeeds
9. On failure, collect runner-side WARP status plus remote Docker disk diagnostics when SSH is still available

---

## Production release publication

A successful `deploy.yml` completion triggers `publish-release.yml`. This separate workflow verifies the exact production attempt and confirms the application SHA before publishing approved notes. Configure the [protected publication environment](../../scripts/release/README.md#automatic-publication) before activation. No publication step deploys to a host. Run [read-only verification](../../scripts/release/README.md#verify-a-release) to investigate discrepancies.

## Deploy Script

### Phases

```mermaid
flowchart TD
  A[deploy.sh] --> B["[1] Preflight"]
  B --> C["[2] Checkout"]
  C --> D["[3] Backup"]
  D --> E["[4] Build"]
  E --> F["[5] Migrate"]
  F -->|Fail| R[ROLLBACK]
  F --> G["[6] Deploy"]
  G -->|Fail| R
  G --> H["[7] Health Check"]
  H -->|Fail| R
  H --> I["[8] Cleanup"]
  I --> J[SUCCESS exit 0]
  R --> K[exit 1]
```

| Phase | Action |
|-------|--------|
| Preflight | Validate git, docker, env file, compose config |
| Checkout | `git fetch` + checkout + reset to target SHA |
| Backup | Wait for backup-safe Postgres (`pg_isready` + `SELECT NOT pg_is_in_recovery()`), then run atomic `pg_dump \| gzip` backup before any image builds |
| Build | Enforce Docker disk preflight (`DEPLOY_MIN_DOCKER_FREE_GB=25`, `DEPLOY_MIN_DOCKER_FREE_PERCENT=15` by default), then `docker compose --profile migrate build` |
| Migrate | `docker compose run --rm migrate` + post-migration verification |
| Deploy | `docker compose up -d --remove-orphans` |
| Health Check | API `/health/live` (30s) + Web `/` (20s) |
| Cleanup | Success-only tagged app-image cleanup, plus bounded exit cleanup (`docker container prune`, `docker image prune`, `docker builder prune --keep-storage`) on every exit |

**Rollback**: Restores previous branch/SHA, rebuilds images, restores DB from backup, `docker compose up -d`.

### Backup and disk guardrails

- `DEPLOY_POSTGRES_BACKUP_READY_TIMEOUT_SECONDS` defaults to `120` seconds for the backup-safe readiness gate.
- `infra/scripts/backup-postgres.sh` writes dumps atomically via a temporary file and renames only after `pg_dump | gzip` succeeds.
- Backup retention defaults are environment-aware: production keeps `30` days / `60` files; dev keeps `7` days / `20` files.
- Retention overrides use `BACKUP_RETAIN_DAYS` and `BACKUP_RETAIN_MAX_FILES`; legacy `RETAIN_DAYS` remains a supported alias for the day-based retention value.
- `deploy.sh` and `redeploy-service.sh` both run the shared Docker disk helper before builds and perform bounded exit cleanup, but the GitHub workflow itself does not run any remote cleanup commands.
- Docker disk diagnostics use `docker info` plus filesystem `df` checks. On QNAP Container Station, the reported Docker root can be private to the container-station administrator, so diagnostics fall back to the nearest inspectable parent filesystem. Detailed `docker system df` is opt-in with `DEPLOY_DOCKER_SYSTEM_DF=1` because it can take several minutes on QNAP.

### Options

| Option | Description |
|--------|-------------|
| `-e`, `--environment ENV` | `production` or `dev` (default: `production`) |
| `-b`, `--branch BRANCH` | Deploy from this branch (default: `main`) |
| `-s`, `--select-branch` | Dev only. Interactively choose branch (requires TTY) |
| `-t`, `--image-tag TAG` | Image tag for app images (default: short SHA) |
| `-f`, `--force` | Dev only. Allow deploy with uncommitted changes |
| `DEPLOY_SHA` | Commit SHA to deploy (must be reachable from branch) |

### Logging

Each deploy writes a timestamped log and per-container log snapshots to `~/.local/state/vakwen/<environment>/logs/deploy/`. Logs older than 30 days are pruned automatically. Remote workflow runs also emit fast Docker disk diagnostics before deploy, after successful deploys, and again in failure handling when the runner can still reach the host.

---

## Validation Script

`infra/scripts/validate-local.sh` validates the local Docker stack end-to-end:

1. Preflight — check docker, compose file, env file
2. Build — `docker compose --profile migrate build`
3. Start infra — postgres + redis, wait for healthy (60s)
4. Migrate — run migrate container
5. Start apps — api + web containers
6. Health check — API `/health/live` (30s), Web `/` (20s)
7. Summary — `docker compose ps`

Pass `--teardown` to tear down after validation. Accessible via `npm run dev:docker:validate` (or `:teardown`).

---

## Service Redeploy

`infra/scripts/redeploy-service.sh` rebuilds and restarts a single service. It uses the same Docker disk preflight and bounded exit cleanup helper as the full deploy path:

```bash
bash infra/scripts/redeploy-service.sh -e local web
bash infra/scripts/redeploy-service.sh -e dev api
```

Options: `-e ENV` (required), `--with-deps` (restart dependents), service name (`api` or `web`).

---

Production uses only the full deployment workflow. See the [production runbook](runbook.md#52-automated-production-deploy) for the protected history writer, `RELEASE_MAINTAINER`, `RELEASE_WRITER_CLIENT_ID`, `RELEASE_WRITER_PRIVATE_KEY`, host provisioning, manual retry and recovery.

## GitHub Environment Secrets

| Name | Type | Purpose |
|------|------|---------|
| `CF_ACCESS_CLIENT_ID` | Secret | Cloudflare WARP service token Client ID |
| `CF_ACCESS_CLIENT_SECRET` | Secret | Cloudflare WARP service token Client Secret |
| `CF_TEAM_NAME` | Secret | Cloudflare Zero Trust team name |
| `DEPLOY_SSH_KEY` | Secret | Private SSH deploy key (OpenSSH format) |
| `DEPLOY_KNOWN_HOSTS` | Secret | Verified `known_hosts` entry for deploy host |
| `DEPLOY_HOST` | Secret/Variable | Private IP or hostname for SSH over WARP |
| `DEPLOY_USER` | Secret/Variable | SSH user for remote deploy |
| `DEPLOY_PATH` | Secret/Variable | Absolute repo path on deploy host (no `~`) |

Both environments use separate values for shared deployment secrets. Keep the deployment writer and verifier settings exclusive to production. Configure publication separately in `release-publication`.

---

## Related Docs

- [Runbook](./runbook.md) — deploy flow details, rollback procedures, troubleshooting
- [System Architecture](../001-architecture/architecture.md) — deployment topology, container layout
- [Environment Variables](./environment-variables.md) — all env vars used by CI and deploy
