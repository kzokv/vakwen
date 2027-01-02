import { readFile } from "node:fs/promises";
import { expect, vi } from "vitest";
import type { Pool } from "pg";
import * as migrations from "../../src/persistence/migrationManifest.js";
import { PostgresPersistence } from "../../src/persistence/postgres.js";
import { generateCurrencyWalletSnapshots } from "../../src/services/currencyWalletSnapshotGeneration.js";

type Options = { databaseUrl: string; redisUrl: string };
type UpgradeFixture = { pool: Pool; options: Options };
const pointsMigration = "128_points_settlement.sql";

async function balances(pool: Pool) {
  return (await pool.query(`
    SELECT (SELECT array_agg(id ORDER BY id) FROM users) AS users,
      (SELECT array_agg(id ORDER BY id) FROM accounts) AS accounts,
      (SELECT array_agg(id ORDER BY id) FROM trade_events) AS trades,
      (SELECT array_agg(id ORDER BY id) FROM lots) AS lots,
      (SELECT array_agg(id ORDER BY id) FROM cash_ledger_entries) AS entries,
      (SELECT SUM(amount)::float8 FROM cash_ledger_entries) AS balance,
      (SELECT SUM(open_quantity)::float8 FROM lots) AS quantity,
      (SELECT SUM(total_cost_amount)::float8 FROM lots) AS cost`)).rows[0];
}

async function migrate(options: Options) {
  const persistence = new PostgresPersistence(options);
  try { await persistence.init(); } finally { await persistence.close(); }
}

export async function seedLegacyPortfolio({ pool, options }: UpgradeFixture, directory: string) {
  const manifest = await migrations.loadMigrationManifest(directory);
  // Run the actual bootstrap and numbered migrations with the pre-purchase manifest.
  const historical = vi.spyOn(migrations, "loadMigrationManifest").mockResolvedValueOnce({
    ...manifest, numberedMigrations: manifest.numberedMigrations.filter(file => file < "126_"),
  });
  const legacy = new PostgresPersistence(options);
  try {
    await legacy.init();
    await legacy.ensureDevBypassUser();
    expect((await pool.query("SELECT name FROM schema_migrations WHERE name >= '126_' AND name < '131_'")).rows).toEqual([]);
    // Booking and replay both identify a purchase lot by lot-<trade id>.
    await pool.query(`
      INSERT INTO trade_fee_policy_snapshots (id, user_id, profile_id_at_booking, profile_name_at_booking,
        board_commission_rate, commission_discount_percent, minimum_commission_amount, commission_currency,
        commission_rounding_mode, tax_rounding_mode, stock_sell_tax_rate_bps, stock_day_trade_tax_rate_bps,
        etf_sell_tax_rate_bps, bond_etf_sell_tax_rate_bps, commission_charge_mode, booked_at)
      SELECT 'legacy-fees', user_id, fee_profile_id, 'Broker', 0, 0, 0, 'TWD',
        'FLOOR', 'FLOOR', 30, 15, 10, 0, 'CHARGED_UPFRONT', '2026-01-02 09:00:00'
      FROM accounts WHERE user_id='user-1';
      INSERT INTO trade_events (id,user_id,account_id,ticker,market_code,instrument_type,trade_type,
        quantity,unit_price,price_currency,trade_date,trade_timestamp,booking_sequence,commission_amount,
        tax_amount,is_day_trade,fee_policy_snapshot_id,source,source_reference,booked_at,fees_source)
      SELECT 'legacy-purchase',user_id,id,'2330','TW','STOCK','BUY',1,100,'TWD','2026-01-02',
        '2026-01-02 09:00:00',1,0,0,false,'legacy-fees','manual','legacy-purchase','2026-01-02 09:00:00','MANUAL'
      FROM accounts WHERE user_id='user-1';
      INSERT INTO lots (id,account_id,ticker,open_quantity,total_cost_amount,opened_at,opened_sequence,cost_currency)
      SELECT 'lot-legacy-purchase',id,'2330',1,100,'2026-01-02',1,'TWD' FROM accounts WHERE user_id='user-1';
      INSERT INTO cash_ledger_entries (id,user_id,account_id,entry_date,entry_type,amount,currency,
        related_trade_event_id,source,source_reference,booked_at)
      SELECT 'legacy-entry',user_id,id,'2026-01-02','TRADE_SETTLEMENT_OUT',-100,'TWD',
        'legacy-purchase','trade_settlement','legacy-purchase','2026-01-02 09:00:00' FROM accounts WHERE user_id='user-1';
    `);
    const before = await balances(pool);
    expect(before).toMatchObject({ trades: ["legacy-purchase"], lots: ["lot-legacy-purchase"], entries: ["legacy-entry"], balance: -100, cost: 100, quantity: 1 });
    return before;
  } finally { historical.mockRestore(); await legacy.close(); }
}

// Start with a real pre-126 purchase and a cent-rounded wallet snapshot from before migration 129.
export async function verifyHistoricalWalletRebuild(fixture: UpgradeFixture, directory: string) {
  const { pool, options } = fixture;
  await seedLegacyPortfolio(fixture, directory);
  const userId = "user-1";
  const { account_id: twd } = (await pool.query("SELECT account_id FROM trade_events WHERE id='legacy-purchase'")).rows[0];
  await pool.query(`
    UPDATE trade_events SET commission_amount=0.0025 WHERE id='legacy-purchase';
    UPDATE lots SET total_cost_amount=100.0025 WHERE id='lot-legacy-purchase';
    UPDATE cash_ledger_entries SET amount=-100.0025 WHERE id='legacy-entry';
    INSERT INTO accounts (id,user_id,name,fee_profile_id,default_currency,account_type)
      VALUES ('legacy-usd','user-1','USD','legacy-usd-fees','USD','wallet');
    INSERT INTO fee_profiles (id,account_id,name,commission_rate_bps,commission_discount_bps,
      minimum_commission_amount,commission_currency,commission_rounding_mode,tax_rounding_mode,
      stock_sell_tax_rate_bps,stock_day_trade_tax_rate_bps,etf_sell_tax_rate_bps,bond_etf_sell_tax_rate_bps,
      board_commission_rate,commission_discount_percent,commission_charge_mode)
      VALUES ('legacy-usd-fees','legacy-usd','Default',14,7200,20,'USD','FLOOR','FLOOR',30,15,10,0,1.425,28,'CHARGED_UPFRONT');
    INSERT INTO cash_ledger_entries (id,user_id,account_id,entry_date,entry_type,amount,currency,source,source_reference,booked_at)
      VALUES ('opening','user-1','legacy-usd','2025-12-31','MANUAL_ADJUSTMENT',20,'USD','manual','opening','2025-12-31');
  `);
  for (const [day, native, usd, rate] of [[1, 200, -6.4, 0.032], [3, 100, -3, 0.03], [4, -100, 3.4, 0.034]] as const) {
    const id = `00000000-0000-4000-8000-00000000000${day}`;
    for (const [account, currency, amount, fx] of [[twd, "TWD", native, rate], ["legacy-usd", "USD", usd, 1]] as const) {
      await pool.query(`INSERT INTO cash_ledger_entries (id,user_id,account_id,entry_date,entry_type,amount,currency,
        source,source_reference,booked_at,fx_transfer_id,fx_rate_to_usd)
        VALUES ($1,$2,$3,$4::date,$5,$6,$7,'fx_transfer',$1,$4::date,$8,$9)`,
      [`${id}-${currency}`, userId, account, `2026-01-0${day}`, amount > 0 ? "FX_TRANSFER_IN" : "FX_TRANSFER_OUT", amount, currency, id, fx]);
    }
  }
  await pool.query(`INSERT INTO currency_wallet_snapshots (user_id,account_id,currency,date,balance_native,
    wac_fx_to_usd,realized_fx_pnl_lifetime,generation_run_id)
    VALUES ($1,$2,'TWD','2026-01-04',100,0.031,0.30,'legacy')`, [userId, twd]);
  const ledger = async () => (await pool.query(`SELECT id,amount,fx_rate_to_usd FROM cash_ledger_entries ORDER BY id`)).rows;
  const original = await ledger();
  const check = await readFile(new URL("../../../../db/checks/wallet-reconciliation.sql", import.meta.url), "utf8");
  const persistence = new PostgresPersistence(options);
  try {
    await persistence.init();
    expect((await pool.query("SELECT balance_native::float8 AS balance FROM currency_wallet_snapshots")).rows).toEqual([{ balance: 100 }]);
    expect((await pool.query(check)).rows).toContainEqual(expect.objectContaining({ account_id: twd, mismatched_days: "4" }));
    for (let pass = 0; pass < 2; pass++) {
      await generateCurrencyWalletSnapshots(userId, persistence);
      const rows = await pool.query(`SELECT account_id, date::text, balance_native::float8 AS cash,
        wac_fx_to_usd::float8 AS wac, realized_fx_pnl_lifetime::float8 AS gain
      FROM currency_wallet_snapshots WHERE user_id=$1 ORDER BY date`, [userId]);
      expect(rows.rows).toHaveLength(8);
      expect((await pool.query(check)).rows).toEqual([expect.objectContaining({
        account_id: twd, first_fx_overdraft: null, mismatched_days: "0",
      })]);
      // The second inflow weights 99.9975 at 0.032 and 100 at 0.030. The final sale realizes USD 0.30.
      expect(rows.rows.filter(row => row.account_id === twd).at(-1)).toMatchObject({
        cash: 99.9975, wac: 0.03099999, gain: 0.30,
      });
      expect(rows.rows.filter(row => row.account_id === "legacy-usd").at(-1)).toMatchObject({ cash: 14, wac: 1, gain: 0 });
      expect(await ledger()).toEqual(original);
    }
    // An old overdrawn transfer can be hidden by a later credit on the same day.
    // Refuse the rebuild without publishing a partial replacement.
    const snapshots = async () => (await pool.query("SELECT * FROM currency_wallet_snapshots ORDER BY account_id,date")).rows;
    const published = await snapshots();
    await pool.query(`UPDATE cash_ledger_entries SET amount=-200 WHERE entry_type='FX_TRANSFER_OUT' AND currency='TWD';
      UPDATE cash_ledger_entries SET amount=6.8 WHERE entry_type='FX_TRANSFER_IN' AND currency='USD';`);
    await pool.query(`INSERT INTO cash_ledger_entries (id,user_id,account_id,entry_date,entry_type,amount,currency,
      source,source_reference,booked_at) VALUES ('later',$1,$2,'2026-01-04','MANUAL_ADJUSTMENT',100,'TWD',
      'manual','later','2026-01-04 12:00:00')`, [userId, twd]);
    const report = await pool.query(check);
    expect(report.rows.find(row => row.account_id === twd)).toMatchObject({
      first_fx_overdraft: "2026-01-04", mismatched_days: "0",
    });
    await expect(generateCurrencyWalletSnapshots(userId, persistence)).rejects.toMatchObject({
      name: "InsufficientWalletBalanceError", details: { available: 199.9975, requested: 200 },
    });
    expect(await snapshots()).toEqual(published);
  } finally { await persistence.close(); }
}

export async function verifyUpgradedPortfolio({ pool, options }: UpgradeFixture, before: Awaited<ReturnType<typeof balances>>) {
  for (let pass = 0; pass < 2; pass++) {
    await migrate(options);
    expect(await balances(pool)).toEqual(before);
    const applied = await pool.query("SELECT name,checksum FROM schema_migrations WHERE name >= '126_' AND name < '131_' ORDER BY name");
    expect(applied.rows.map(row => row.name)).toEqual(["126_purchase_context.sql", "127_lot_cost_precision.sql", pointsMigration, "129_wallet_balance_precision.sql", "130_reward_funding_policy.sql"]);
    for (const row of applied.rows) expect(row.checksum).toMatch(/^[a-f0-9]{64}$/);
    expect((await pool.query("SELECT points_funding, broker_gross_amount, purchase_method, settlement_date FROM trade_events")).rows)
      .toEqual([{ points_funding: null, broker_gross_amount: null, purchase_method: null, settlement_date: null }]);
  }
  const checks = await pool.query(`SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
    WHERE conrelid='cash_ledger_entries'::regclass AND convalidated AND conname IN
    ('cash_ledger_entries_amount_check','ck_cash_ledger_entries_entry_type_amount_direction')`);
  expect(checks.rows).toHaveLength(2);
  for (const check of checks.rows) {
    expect(check.definition).toContain("TRADE_SETTLEMENT_OUT");
    expect(check.definition).toContain("related_trade_event_id IS NOT NULL");
  }
  await expect(pool.query("UPDATE cash_ledger_entries SET amount=0 WHERE id='legacy-entry'")).rejects.toMatchObject({ code: "23514" });
  await expect(pool.query("UPDATE cash_ledger_entries SET amount=1 WHERE id='legacy-entry'")).rejects.toMatchObject({ code: "23514" });
  await expect(pool.query("UPDATE cash_ledger_entries SET amount=0,entry_type='MANUAL_ADJUSTMENT',source='manual',related_trade_event_id=NULL WHERE id='legacy-entry'"))
    .rejects.toMatchObject({ code: "23514" });
  expect(await balances(pool)).toEqual(before);
}

export async function verifyPointsRecovery({ pool, options }: UpgradeFixture, ids: { fundedId: string; cashId: string }) {
  const before = await balances(pool);
  const facts = async () => (await pool.query(`SELECT t.id,t.points_funding,c.id AS entry_id,c.amount::float8 AS amount
    FROM trade_events t JOIN cash_ledger_entries c ON c.related_trade_event_id=t.id ORDER BY t.id`)).rows;
  const payments = await facts();
  expect(payments).toHaveLength(5);
  expect(payments).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: "legacy-purchase", amount: -100, points_funding: null }),
    expect.objectContaining({ id: ids.fundedId, amount: 0 }),
    expect.objectContaining({ id: ids.cashId, amount: -103 }),
  ]));
  await expect(pool.query("UPDATE cash_ledger_entries SET source_reference='unrelated' WHERE related_trade_event_id=$1", [ids.fundedId]))
    .rejects.toMatchObject({ code: "23514" });
  await expect(pool.query("UPDATE cash_ledger_entries SET currency='USD' WHERE related_trade_event_id=$1", [ids.fundedId]))
    .rejects.toMatchObject({ code: "23514" });
  await pool.query("DELETE FROM schema_migrations WHERE name=$1", [pointsMigration]);
  await migrate(options);
  await migrate(options);
  expect((await pool.query("SELECT checksum FROM schema_migrations WHERE name=$1", [pointsMigration])).rows)
    .toEqual([{ checksum: expect.stringMatching(/^[a-f0-9]{64}$/) }]);
  expect(await balances(pool)).toEqual(before);
  expect(await facts()).toEqual(payments);
}
