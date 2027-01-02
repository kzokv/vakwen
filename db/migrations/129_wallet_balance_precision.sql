-- Retain the existing 18 integer digits while matching the four-place cash ledger.
ALTER TABLE currency_wallet_snapshots
  ALTER COLUMN balance_native TYPE NUMERIC(22, 4);
