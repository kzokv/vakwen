-- One external redemption belongs to the owning purchase. NULL preserves cash trades.
ALTER TABLE trade_events ADD COLUMN IF NOT EXISTS points_funding jsonb
  CHECK (points_funding IS NULL OR (trade_type = 'BUY' AND jsonb_typeof(points_funding) = 'object'));

-- Historical installations kept the original amount_ntd constraint name.
ALTER TABLE cash_ledger_entries
  DROP CONSTRAINT IF EXISTS cash_ledger_entries_amount_ntd_check,
  DROP CONSTRAINT IF EXISTS cash_ledger_entries_amount_check,
  DROP CONSTRAINT IF EXISTS ck_cash_ledger_entries_entry_type_amount_direction;
ALTER TABLE cash_ledger_entries
  ADD CONSTRAINT cash_ledger_entries_amount_check CHECK (
    amount <> 0 OR (entry_type = 'TRADE_SETTLEMENT_OUT' AND source = 'trade_settlement'
      AND related_trade_event_id IS NOT NULL AND amount = 0)
  ),
  ADD CONSTRAINT ck_cash_ledger_entries_entry_type_amount_direction CHECK (
    (entry_type IN ('TRADE_SETTLEMENT_IN','DIVIDEND_RECEIPT','FX_TRANSFER_IN','CAPITAL_REPAYMENT_RECEIPT','CAPITAL_FRACTION_RECEIPT') AND amount > 0)
    OR (entry_type IN ('TRADE_SETTLEMENT_OUT','DIVIDEND_DEDUCTION','FX_TRANSFER_OUT','CAPITAL_REDUCTION_FEE_PAYMENT') AND amount < 0)
    OR entry_type IN ('MANUAL_ADJUSTMENT','REVERSAL')
    OR (entry_type = 'TRADE_SETTLEMENT_OUT' AND source = 'trade_settlement'
      AND related_trade_event_id IS NOT NULL AND amount = 0)
  );
