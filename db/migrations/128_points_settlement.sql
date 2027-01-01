-- One external redemption belongs to the owning purchase. NULL preserves cash trades.
ALTER TABLE trade_events ADD COLUMN IF NOT EXISTS points_funding jsonb;
ALTER TABLE trade_events DROP CONSTRAINT IF EXISTS trade_events_points_funding_check;
ALTER TABLE trade_events ADD CONSTRAINT trade_events_points_funding_check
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

-- A CHECK cannot inspect the parent trade. Require its canonical reference so
-- ux_cash_ledger_entries_account_source_reference also excludes duplicate zeros.
CREATE OR REPLACE FUNCTION guard_points_settlement() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.amount = 0 AND (
    NEW.source_reference IS DISTINCT FROM NEW.related_trade_event_id OR
    NEW.fx_rate_to_usd IS NOT NULL OR NEW.reversal_of_cash_ledger_entry_id IS NOT NULL OR
    NOT EXISTS (
      SELECT 1 FROM trade_events t
      WHERE t.id = NEW.related_trade_event_id AND t.user_id = NEW.user_id
        AND t.account_id = NEW.account_id AND t.price_currency = NEW.currency
        AND t.trade_date = NEW.entry_date AND t.trade_type = 'BUY'
        AND t.points_funding->>'currency' = NEW.currency
        AND t.points_funding->'cashAmount' = '0'::jsonb
        AND t.points_funding->>'evidence' IN ('USER_INSTRUCTION', 'BROKER_STATEMENT')
    )
  ) THEN
    RAISE EXCEPTION 'Zero settlement requires a matching points purchase' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS check_points_settlement ON cash_ledger_entries;
CREATE TRIGGER check_points_settlement BEFORE INSERT OR UPDATE ON cash_ledger_entries
  FOR EACH ROW EXECUTE FUNCTION guard_points_settlement();
