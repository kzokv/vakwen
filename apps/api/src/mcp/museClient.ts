export const MUSE_CLIENT_ID = "vakwen-muse";
export const MUSE_CLIENT_METADATA_PATH = "/.well-known/mcp/clients/muse.json";
export const MUSE_CALLBACK = "https://agent.meta.ai/api/hatch/oauth/callback";

export function isMuseClientId(clientId: string, issuer: string): boolean {
  return clientId === MUSE_CLIENT_ID || clientId === `${issuer}${MUSE_CLIENT_METADATA_PATH}`;
}

export function museClientMetadata(clientId: string) {
  return {
    client_id: clientId,
    client_name: "Meta Muse",
    redirect_uris: [MUSE_CALLBACK],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
}
