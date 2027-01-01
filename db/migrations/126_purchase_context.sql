-- Legacy trades retain their original facts. Missing method reads as unknown.
ALTER TABLE trade_events
  ADD COLUMN IF NOT EXISTS broker_gross_amount numeric(20,4)
    CHECK (broker_gross_amount IS NULL OR (trade_type = 'BUY' AND broker_gross_amount > 0)),
  ADD COLUMN IF NOT EXISTS transaction_note text,
  ADD COLUMN IF NOT EXISTS settlement_date date,
  ADD COLUMN IF NOT EXISTS purchase_method text
    CHECK (purchase_method IS NULL OR (trade_type = 'BUY' AND purchase_method IN ('ONE_TIME', 'RECURRING', 'UNKNOWN')));

ALTER TABLE ai_transaction_draft_rows
  ADD COLUMN IF NOT EXISTS settlement_date date,
  ADD COLUMN IF NOT EXISTS purchase_method text CHECK (purchase_method IN ('ONE_TIME', 'RECURRING', 'UNKNOWN'));

-- Preserve booked charges at the same scale as trade_events and lots.
ALTER TABLE daily_holding_snapshots
  ALTER COLUMN cost_basis_native TYPE numeric(22,4);
