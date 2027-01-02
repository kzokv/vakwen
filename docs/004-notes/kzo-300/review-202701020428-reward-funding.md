# KZO-300 reward funding review

The standards and specification reviews covered the changes from `d00d6167` through `c5959489`. This follow-up addresses the findings.

## Standards

- Moved web API requests into a service and bilingual settings copy into the admin dictionary. Both clients share the typed owner and policy responses. The API resolves a selected audience in a single database query.
- Added invalid-policy and submission-hook tests. Traditional Chinese users now see the underlying error for unrelated cash trades and draft operations. Only funding denials receive policy-specific guidance.
- Shared the draft selection check between the widget and AI Inbox. Server checks at preflight and commit are intentionally independent because an administrator can change access between those steps.

## Spec

- The history list supplies a funding category. During a pause, both split and points-only purchases keep their correction links even when detailed evidence is absent. Cash purchases remain ineligible.
- Widget tools receive the portfolio owner ID. The widget refreshes eligibility on restore and replaces the active batch on portfolio changes. Disabled funded rows cannot be posted or re-included.
- Funding authorization now runs in the transaction that saves a funded draft, including row edits, reinclusion and audit events. A test revokes access after preflight and checks that no batch or notification survives.
- Added coverage for a split purchase in a newly created account, an excluded second owner, selected-owner OAuth entry and a delegate switching between enabled and disabled access.

## Verification

All eight regression commands in AGENTS.md passed after the fixes. The managed upgrade scenario exercised migrations through 130, a second persistence client, a stale approval, correction during pause and a restart. The tests used synthetic portfolios. Deployment and migration of live access remain separate operations.
