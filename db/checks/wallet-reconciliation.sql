-- KZO-301. Read-only. Match the active accounts, reversal exclusions and order
-- used by getCashLedgerEntriesForWalletReplay. Inspect outflows before grouping
-- by day because a later credit can hide an earlier overdraft.
WITH running AS (
  SELECT c.user_id, c.account_id, c.currency, c.entry_date, c.booked_at, c.id,
         c.entry_type, c.amount,
         SUM(c.amount) OVER (
           PARTITION BY c.user_id, c.account_id, c.currency
           ORDER BY c.entry_date, c.booked_at, c.id ROWS UNBOUNDED PRECEDING
         ) AS balance
  FROM cash_ledger_entries c
  JOIN accounts a ON a.id = c.account_id AND a.user_id = c.user_id
  WHERE a.deleted_at IS NULL AND c.reversal_of_cash_ledger_entry_id IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM cash_ledger_entries r
      WHERE r.user_id = c.user_id AND r.reversal_of_cash_ledger_entry_id = c.id
    )
), daily AS (
  SELECT user_id, account_id, currency, entry_date AS date,
         SUM(SUM(amount)) OVER (PARTITION BY user_id, account_id, currency ORDER BY entry_date) AS expected,
         BOOL_OR(entry_type = 'FX_TRANSFER_OUT' AND balance < 0) AS overdrawn,
         BOOL_OR(amount <> ROUND(amount, 2)) AS fractional
  FROM running
  GROUP BY user_id, account_id, currency, entry_date
), published AS (
  SELECT s.user_id, s.account_id, s.currency, s.date, s.balance_native
  FROM currency_wallet_snapshots s
  JOIN accounts a ON a.id = s.account_id AND a.user_id = s.user_id
  WHERE a.deleted_at IS NULL
)
SELECT user_id, account_id, currency,
       MIN(date) FILTER (WHERE fractional) AS first_fractional_date,
       MIN(date) FILTER (WHERE overdrawn) AS first_fx_overdraft,
       COUNT(*) FILTER (WHERE expected IS DISTINCT FROM balance_native) AS mismatched_days
FROM daily FULL JOIN published USING (user_id, account_id, currency, date)
GROUP BY user_id, account_id, currency
HAVING BOOL_OR(fractional) OR BOOL_OR(overdrawn) OR BOOL_OR(expected IS DISTINCT FROM balance_native)
ORDER BY user_id, account_id, currency;
