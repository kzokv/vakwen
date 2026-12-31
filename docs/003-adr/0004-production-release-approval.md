# ADR-0004 — Approve promotion and publish after production succeeds

## Status

Accepted

## Context

Vakwen deploys automatically after successful CI on `main`. A separate publication approval could leave production running a revision missing from the release history.

## Decision

The web app, API, MCP tools, shared libraries, and database migrations ship together under one Vakwen version. This gives incident investigations a single revision to compare across components, even when only one component changed.

The first release, `v1.0.0`, establishes the compatibility baseline without redeploying. During baseline preparation, the agent creates the release ticket, verifies the exact commit running in production against the successful deployment record, and presents a baseline report. For this release alone, the maintainer explicitly approves the verified commit and release notes in place of merging a promotion PR. Only then may automation tag that commit and publish the release. Release numbering starts with that revision.

From `v1.0.0` onward, an incompatible change to a public API, MCP tool contract, supported data format, or established financial or accounting rule requires a major version bump. Users rely on the meaning of financial results even when the data format stays the same. Replacing the existing return methodology incompatibly is a major change, adding an optional method is a minor change, and fixing a calculation to follow the existing rule is a patch even if historical returns change.

A revision containing only backward-compatible maintenance changes receives a patch bump. This keeps releases in version order even when users see no change. Group these changes under Maintenance in the release notes.

Keep the `vakwen-release` skill in `.agents/skills/vakwen-release/` so changes to its instructions can be reviewed alongside Vakwen's deployment workflows. Its planned commands are `review`, `prepare`, `baseline`, `verify`, and `recover`.

Each week, Codex compares dev with the latest confirmed production deployment. Verified identical trees skip review. Otherwise Codex reviews unreleased changes, recommends a version when evidence is complete, and flags blockers. The maintainer can also request release preparation at any time. Neither trigger authorizes deployment.

During preparation, the agent explains the compatibility impact and drafts release notes. A human can accept or override the recommended version when approving promotion to `main`. Deterministic checks validate the selected version against the release rules. Promotion approval authorizes automatic publication of the approved version once that revision deploys successfully to production.

Standard releases use a `dev` to `main` promotion PR. For an urgent production fix, branch from `main` and open a dedicated hotfix PR targeting `main` to isolate the fix from unfinished work on `dev`. These are the only exceptions to the `dev` target rule. All Linear, testing, and PR submission requirements still apply. After release, the agent prepares a PR to bring the fix back into `dev`.

For both paths, the agent presents the release proposal in the PR. The maintainer personally merges the PR in GitHub. That merge is the single approval action covering the reviewed merge contents, version, and release notes. Changes to any of these require fresh review before merging. Agents must leave the merge to the maintainer and must not enable auto-merge.

The merge can produce a new commit SHA. Before deployment, automation must verify that the exact `main` commit resulted from the approved PR, its Git tree matches the reviewed merge contents, and CI passed for that commit. Manual and automatic deployments use the same checks. A retry may reuse verified evidence for the same commit. If any check cannot be verified, deployment stops.

Version-controlled release manifests and Git tags are the source of truth for release history. Each manifest records the approved version, exact commit, release notes, and associated tickets. After successful production deployment, the version tag identifies the deployed commit. GitHub Releases publishes this history. Version selection must account for successful deployments even while publication is pending.

Store manifests on the protected `release-history` branch in the Vakwen repository. Keeping these writes separate from `main` and `dev` prevents release bookkeeping from triggering another application deployment.

Weekly reviews are informational and create no release tickets. When the maintainer initiates release preparation, the agent creates one dedicated Linear ticket for that release, including for a hotfix. The agent links the underlying work tickets and tracks scope, approval, deployment, publication, and any recovery attempts. The manifest references the release ticket. Repeated preparation and retries reuse that ticket.

## Consequences

When the agent and maintainer share a GitHub identity, the recorded merge actor alone cannot prove who initiated the merge. Personal merging is a workflow rule under shared credentials.

Each distinct revision gets one release on its first successful production deployment. Failed deployments create no release, and redeploying an existing release preserves its version.

If GitHub publication fails after deployment succeeds, keep production running and allow subsequent promotions. Preserve the approved version, commit, and release notes for automatic publication retries. Retries must avoid duplicate releases. Alert the operator if retries are exhausted.
