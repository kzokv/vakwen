ALTER TABLE ai_connector_connections
  DROP CONSTRAINT IF EXISTS ai_connector_connections_vendor_check,
  ADD CONSTRAINT ai_connector_connections_vendor_check CHECK (
    vendor IN ('openai', 'anthropic', 'openai_codex', 'google', 'microsoft', 'meta', 'generic')
  ),
  DROP CONSTRAINT IF EXISTS ai_connector_connections_client_kind_check,
  ADD CONSTRAINT ai_connector_connections_client_kind_check CHECK (
    client_kind IN ('chatgpt_app', 'claude_ai_connector', 'meta_muse_connector',
                    'claude_code', 'codex_cli', 'gemini_cli', 'copilot_mcp', 'generic_mcp')
  );

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'ai_connector_policy_settings'
      AND column_name = 'allow_meta_muse_connector'
  ) THEN
    ALTER TABLE ai_connector_policy_settings
      ADD COLUMN allow_meta_muse_connector BOOLEAN NOT NULL DEFAULT TRUE;
    UPDATE ai_connector_policy_settings
    SET allow_meta_muse_connector = allow_chatgpt_app;
  END IF;
END $$;

-- Keep any existing OAuth exceptions when adding independent Muse grants.
DO $$
DECLARE
  active_predicate TEXT;
BEGIN
  SELECT pg_get_expr(indpred, indrelid) INTO active_predicate
  FROM pg_index
  WHERE indexrelid = to_regclass('ux_ai_connector_connections_user_client_kind_auth_active');

  active_predicate := COALESCE(active_predicate, 'status = ''active''');
  IF position('meta_muse_connector' IN active_predicate) = 0 THEN
    DROP INDEX IF EXISTS ux_ai_connector_connections_user_client_kind_auth_active;
    EXECUTE format(
      'CREATE UNIQUE INDEX ux_ai_connector_connections_user_client_kind_auth_active
       ON ai_connector_connections (user_id, vendor, client_kind, auth_mode)
       WHERE (%s) AND NOT (auth_mode = ''oauth'' AND client_kind = ''meta_muse_connector'')',
      active_predicate
    );
  END IF;
END $$;

-- Identify the hosted pilot clients by exact ID. Leave the OAuth IDs, credentials,
-- scopes, connection status and any user-chosen label in place.
UPDATE ai_connector_connections AS connection
SET vendor = 'meta',
    client_kind = 'meta_muse_connector',
    capabilities = array_remove(array_remove(capabilities, 'widgets'), 'interactive_ops'),
    display_name = CASE
      WHEN display_name = 'ChatGPT' THEN 'Meta Muse'
      WHEN display_name = 'ChatGPT · ' || connection.id THEN 'Meta Muse · ' || connection.id
      ELSE display_name
    END
WHERE connection.auth_mode = 'oauth'
  AND connection.vendor = 'openai'
  AND connection.client_kind = 'chatgpt_app'
  AND (
    connection.oauth_client_id IN (
      'https://vakwen-dev-api.kzokvdevs.dpdns.org/.well-known/mcp/clients/muse.json',
      'https://vakwen-api.kzokvdevs.dpdns.org/.well-known/mcp/clients/muse.json'
    )
    OR connection.oauth_client_id = (
      SELECT substring(oauth_public_issuer FROM '^https://[^/?#]+') || '/.well-known/mcp/clients/muse.json'
      FROM ai_connector_policy_settings WHERE id = TRUE
    )
  );
