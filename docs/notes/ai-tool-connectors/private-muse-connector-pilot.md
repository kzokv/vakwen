# Private Muse Connector pilot

Use Meta Muse’s custom connector setup to connect to Vakwen’s existing `/mcp` endpoint with OAuth. Paste the full HTTPS client metadata URL into Muse’s **Client ID** field when adding the connector. The pilot uses a test portfolio and grants `portfolio:mcp_read` only.

## Client metadata

Proposed document for the currently documented API hostname. For a test deployment on another hostname, replace the URL in both the document and Muse’s Client ID field.

```json
{
  "client_id": "https://vakwen-api.kzokvdevs.dpdns.org/.well-known/mcp/clients/muse.json",
  "client_name": "Meta Muse",
  "redirect_uris": ["https://agent.meta.ai/api/hatch/oauth/callback"],
  "grant_types": ["authorization_code", "refresh_token"],
  "response_types": ["code"],
  "token_endpoint_auth_method": "none"
}
```

Serve this public document over HTTPS with a `200` response. The checked-in Cloudflare Tunnel setup sends the API hostname directly to Fastify, so the same-host path needs a small Fastify route unless the deployment serves the document at the edge. The proposed URL returned `404` during investigation. The deployed OAuth issuer advertises client metadata document support and S256 PKCE. It does not advertise a registration endpoint.

Vakwen checks the exact Meta callback against its OAuth redirect allowlist and against `redirect_uris` in the document. A plain `muse` Client ID fails for this custom callback. Vakwen currently assigns unrecognized OAuth clients the ChatGPT identity, including when the document declares `client_name` as `Meta Muse`. Dedicated Muse attribution and a server-enforced Muse scope limit require application changes. On the current code, verify the selected grant contains only `portfolio:mcp_read` before approving consent.

## Acceptance

1. Fetch the document without signing in. Confirm its `client_id` is the exact URL entered in Muse and that it lists the Meta callback.
2. Complete Vakwen sign-in and consent with the test user. Verify the callback returns to Muse, OAuth completes, and the resulting connection grants only `portfolio:mcp_read`.
3. Ask Muse for holdings in the test portfolio and verify the result against Vakwen.
4. Revoke the pilot connection in Vakwen and confirm a subsequent holdings request requires authorization again.

## Connection visibility investigation

On 2026-12-12, the development API returned the metadata document at `https://vakwen-dev-api.kzokvdevs.dpdns.org/.well-known/mcp/clients/muse.json`. The production API returned `404` for the same path. Check Settings on the web app paired with the API Muse authorized against, using the Vakwen identity that approved consent.

The code in PR #309 assigns the working metadata URL the ChatGPT client kind and display name. The current connections view lists visible active and pending grants for the signed-in user, independent of client kind. The pilot user saw a ChatGPT connection in development whose last-used time matched their Muse activity. The timestamp supports the attribution diagnosis. The stored client ID would confirm the specific row.

## Setup hint

The Meta Muse setup card in **Settings → AI Connectors → Connect** fills in the MCP URL for the current environment and offers a copyable prompt. Enter `vakwen-muse` in Muse’s Client ID field. The matching metadata URL remains available in setup details for existing installations.

> Connect Vakwen as a custom MCP connector at `<Vakwen MCP URL>` using OAuth. If Muse asks for a Client ID, enter `vakwen-muse`.

## Existing grants

After the migration and API and web update are deployed together, existing Muse authorizations appear under Meta Muse. The migration uses exact stored Client IDs for the hosted pilot and the configured OAuth issuer. It preserves the original Client ID, credentials, scopes, expiry, status, and any custom connection label. Each Client ID stays bound to the authorization and refresh credentials issued for it. Existing installations can continue using their metadata URL.
