# ADR-0003 Browser-session origin and MCP compatibility

## Status

Accepted on 2026-12-13. Implementation is pending.

## Context

The current Compose defaults scope session cookies to a parent domain shared by dev and production. Browser sessions need an environment boundary. MCP clients also depend on stable OAuth and protected-resource identifiers, so changing browser routing can affect already authorized connections.

## Decision

Serve the browser-facing API, sign-in, and consent through one browser origin per environment. Issue a fresh host-only session cookie with the `__Host-` prefix, `Secure`, `Path=/`, and no `Domain` attribute. Require a fresh browser sign-in at cutover and end acceptance of legacy domain-scoped browser session cookies. There is no migration window for those cookies.

Keep the public MCP issuer, token endpoint, and resource identifier stable. Preserve existing MCP authorizations and support fresh authorization through the new browser flow. Browser sign-in and connector authorization have separate lifecycles.

## Consequences

Users sign back in to Vakwen after the cutover. Existing connectors remain authorized and continue using the same identifiers. Before cutover, prepare a rollback build that still requires the `__Host-` cookie and preserves MCP compatibility. Legacy cookie acceptance stays disabled during rollback. A failure in the new authentication path may require a forward fix while browser sign-in is degraded.

Separate DNS namespaces could retain the browser/API split, with wider cookie scope within each environment. Moving the public MCP identifiers as part of the browser routing change would simplify the routing arrangement and could require existing users to reconnect. The chosen design keeps browser credentials host-scoped and avoids a connector migration.

The [implementation plan](../notes/security-and-test-framework-rollout.md) tracks release order and validation.
