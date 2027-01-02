-- Existing account grants must be reviewed before enabling owner-wide access.
CREATE TABLE IF NOT EXISTS reward_funding_policy (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  policy jsonb NOT NULL CHECK (jsonb_typeof(policy) = 'object')
);

INSERT INTO reward_funding_policy (policy)
VALUES ('{"mode":"off","ownerIds":[],"paused":false,"version":0}'::jsonb)
ON CONFLICT (singleton) DO NOTHING;
