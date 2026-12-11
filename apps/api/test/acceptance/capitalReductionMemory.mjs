import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { getHeapStatistics } from "node:v8";
import { Pool } from "pg";
import { buildApp } from "./apps/api/dist/app.js";
import { createTransaction } from "./apps/api/dist/services/portfolio.js";

// Invoked by scripts/test-capital-reduction-memory.sh inside the disposable API container.
assert.equal(process.env.DB_URL, "postgres://app:app@postgres:5432/capital_reduction_memory");
assert.equal(process.env.REDIS_URL, "redis://redis:6379");
const pool = new Pool({ connectionString: process.env.DB_URL });
const userId = "user-1";
const app = await buildApp({ persistenceBackend: "postgres", registerWorkers: false });
const authorization = `Bearer vakwen-dev.${Buffer.from(JSON.stringify({ userId, scopes: ["portfolio:mcp_read", "transaction:write"] })).toString("base64url")}`;
const start = performance.now();
let sessionId;

function readCgroup(paths) {
  for (const path of paths) {
    try { return Number(readFileSync(path, "utf8")); } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  throw new Error(`Missing cgroup metric: ${paths.join(", ")}`);
}

async function mcp(endpoint, method, params, id = method) {
  const response = await fetch(`${endpoint}/mcp`, {
    method: "POST",
    headers: {
      authorization,
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      ...(sessionId && { "mcp-session-id": sessionId }),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    signal: AbortSignal.timeout(120_000),
  });
  const body = await response.text();
  assert.equal(response.status, 200, body);
  sessionId ??= response.headers.get("mcp-session-id");
  const decoded = JSON.parse(body.trim().startsWith("{") ? body : body.split("\n").find(line => line.startsWith("data: ")).slice(6));
  const result = decoded.result;
  assert.equal(decoded.error, undefined, JSON.stringify(decoded));
  assert.notEqual(result.isError, true, JSON.stringify(result));
  return result.structuredContent ?? result;
}

async function unrelatedRows(accountId) {
  const sql = [
    "SELECT to_jsonb(t) AS row FROM trade_events t WHERE account_id <> $1 OR ticker <> 'SYNTH' ORDER BY id",
    "SELECT to_jsonb(l) AS row FROM lots l WHERE account_id <> $1 OR ticker <> 'SYNTH' ORDER BY id",
    "SELECT to_jsonb(c) AS row FROM cash_ledger_entries c JOIN trade_events t ON t.id=c.related_trade_event_id WHERE t.account_id <> $1 OR t.ticker <> 'SYNTH' ORDER BY c.id",
  ];
  return Promise.all(sql.map(async query => (await pool.query(query, [accountId])).rows));
}

try {
  const cap = readCgroup(["/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes"]);
  assert.equal(cap, 512 * 1024 * 1024);
  console.log(JSON.stringify({ phase: "start", node: process.version, capBytes: cap, heapLimitBytes: getHeapStatistics().heap_size_limit }));
  await app.persistence.saveAiConnectorPolicySettings({ groupToggles: { write: true } });
  await app.persistence.upsertInstruments(userId, ["SYNTH", "OTHER"].map(ticker => ({ ticker, type: "STOCK", marketCode: "TW", name: `Synthetic ${ticker}` })));
  const { account: otherAccount } = await app.persistence.createAccount({
    userId, name: "Synthetic Other Account", defaultCurrency: "TWD", accountType: "broker",
    auditInput: { actorUserId: userId },
  });
  const store = await app.persistence.loadStore(userId);
  const accountId = store.accounts.find(account => account.id !== otherAccount.id).id;
  for (const [id, tradeAccount, ticker, quantity] of [
    ["target-buy", accountId, "SYNTH", 3000],
    ["other-ticker-buy", accountId, "OTHER", 100],
    ["other-account-buy", otherAccount.id, "SYNTH", 200],
  ]) {
    createTransaction(store, userId, {
      id, accountId: tradeAccount, ticker, marketCode: "TW", type: "BUY", quantity, unitPrice: 30,
      priceCurrency: "TWD", tradeDate: "2025-01-02", commissionAmount: 0, taxAmount: 0, isDayTrade: false,
    });
  }
  await app.persistence.saveStore(store);
  const announcement = {
    eventId: "synthetic-memory-event", version: 1, ticker: "SYNTH", marketCode: "TW", venue: "TWSE",
    instrumentType: "STOCK", currency: "TWD", officialReference: "synthetic-memory-reference",
    sourceUrl: "https://example.test/synthetic-memory", publishedDate: "2025-01-01", reductionDate: "2025-02-01",
    suspensionStartDate: "2025-02-02", suspensionEndDate: "2025-02-05", exchangeRecordDate: "2025-02-04",
    conversionDate: "2025-02-06", scheduledPaymentDate: "2025-02-10", ratioNumerator: "542.0491512",
    ratioDenominator: "1000", repaymentPerOldShare: "4.579508488", payoutRounding: "FLOOR",
    officialReferencePrice: "57.80", fractionReferencePrice: "56.70",
  };
  await pool.query(`INSERT INTO capital_reduction_announcements(event_id,version,ticker,venue,official_reference,terms)
    VALUES ($1,$2,$3,$4,$5,$6)`, [announcement.eventId, announcement.version, announcement.ticker, announcement.venue, announcement.officialReference, announcement]);
  await pool.query(`INSERT INTO market_data.instruments(ticker,name,instrument_type,market_code,last_synced_at)
    SELECT 'CAT'||i, 'Synthetic instrument '||i, 'STOCK', 'TW', now() FROM generate_series(1,33947) i`);
  await pool.query(`INSERT INTO market_data.dividend_events(id,ticker,market_code,event_type,ex_dividend_date,payment_date,cash_dividend_per_share,cash_dividend_currency,source)
    SELECT 'synthetic-dividend-'||i,'CAT'||i,'TW','CASH','2025-01-02'::date,'2025-02-01'::date,1,'TWD','synthetic' FROM generate_series(1,22915) i`);
  const preserved = await unrelatedRows(accountId);
  assert.deepEqual(preserved.map(rows => rows.length), [2, 2, 2]);

  const endpoint = await app.listen({ host: "127.0.0.1", port: 0 });
  await mcp(endpoint, "initialize", {
    protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "synthetic-memory-acceptance", version: "1" },
  });
  assert.ok(sessionId);
  const call = (name, args) => mcp(endpoint, "tools/call", { name, arguments: args }, `synthetic-${name}`);
  const contexts = await call("list_portfolio_contexts", {});
  const self = contexts.portfolios.find(entry => entry.isSelf);
  assert.ok(self, "MCP must resolve the synthetic portfolio owner");
  const portfolio = { label: self.label, ...(self.email && { email: self.email }) };
  console.log(JSON.stringify({ phase: "preview_begin", instrumentsAdded: 33947, dividendEventsAdded: 22915 }));
  const previewStart = performance.now();
  const preview = await call("preview_capital_reduction", { portfolio, input: {
    operation: "POST", accountId, ticker: "SYNTH", confirmedWholeQuantity: 1626, announcement,
    evidenceReference: "Synthetic acceptance evidence", reason: "Synthetic memory acceptance", repaymentReceipts: [],
  } });
  const previewMs = performance.now() - previewStart;
  assert.deepEqual(preview.blockers, []);
  assert.equal(preview.calculation.wholeQuantity, 1626);
  assert.equal(preview.calculation.grossRepaymentAmount, 13738);
  assert.equal(Math.round((preview.calculation.wholeCostAmount + preview.calculation.fractionalCostAmount) * 100), 7626200);
  assert.equal((await pool.query("SELECT id FROM account_capital_reductions")).rowCount, 0);
  console.log(JSON.stringify({ phase: "preview_complete", previewMs, processPeakRssKiB: process.resourceUsage().maxRSS }));

  const confirmStart = performance.now();
  const action = await call("confirm_capital_reduction", { portfolio, confirmation: {
    previewId: preview.previewId, fingerprint: preview.fingerprint, confirmationDigest: preview.confirmationDigest,
    confirmationSummary: preview.confirmationSummary, confirmed: true,
  } });
  const confirmMs = performance.now() - confirmStart;
  assert.equal(action.status, "POSTED");
  assert.equal(action.calculation.wholeQuantity, 1626);
  assert.equal(action.reconciliation.outstandingRepaymentAmount, 13738);
  assert.equal(action.reconciliation.cashAmount, 0);
  const posted = await pool.query("SELECT id, status FROM account_capital_reductions");
  assert.deepEqual(posted.rows, [{ id: action.id, status: "POSTED" }]);
  const settlements = await pool.query("SELECT id FROM cash_ledger_entries WHERE related_capital_reduction_id=$1", [action.id]);
  assert.equal(settlements.rowCount, 0);
  const result = await pool.query("SELECT open_quantity,total_cost_amount FROM lots WHERE account_id=$1 AND ticker='SYNTH'", [accountId]);
  assert.equal(result.rowCount, 1);
  assert.equal(result.rows[0].open_quantity, 1626);
  assert.equal(Number(result.rows[0].total_cost_amount), preview.calculation.wholeCostAmount);
  assert.deepEqual(await unrelatedRows(accountId), preserved);
  console.log(JSON.stringify({
    phase: "confirm_complete", confirmMs, quantity: result.rows[0].open_quantity,
    cost: result.rows[0].total_cost_amount, outstandingRepayment: action.reconciliation.outstandingRepaymentAmount,
    unrelatedRowsPreserved: preserved.reduce((total, rows) => total + rows.length, 0),
    processPeakRssKiB: process.resourceUsage().maxRSS,
  }));

  // Publication follows the final persistence read. Waiting for it keeps the
  // health check and shutdown from racing an unfinished background operation.
  const generationPublished = () => app.eventBus.getEventsSince(userId, 0).some(event =>
    event.type === "currency_wallet_recomputed" && event.data.accountId === accountId && event.data.reason === "capital_reduction",
  );
  for (let attempt = 0; attempt < 240 && !generationPublished(); attempt++) await delay(250);
  assert.ok(generationPublished(), "Post-confirm snapshot and wallet generation must finish publishing");
  const generation = await pool.query("SELECT facts->'actions'->0->'generation'->>'status' AS status FROM capital_reduction_state WHERE user_id=$1", [userId]);
  const generationStatus = generation.rows[0]?.status;
  assert.equal(generationStatus, "current");
  const health = await fetch(`${endpoint}/health/live`, { signal: AbortSignal.timeout(5000) });
  assert.equal(health.status, 200);
  await health.text();
  console.log(JSON.stringify({
    phase: "pass", previewMs, confirmMs, elapsedMs: performance.now() - start, generationStatus,
    processPeakRssKiB: process.resourceUsage().maxRSS,
    containerPeakBytes: readCgroup(["/sys/fs/cgroup/memory.peak", "/sys/fs/cgroup/memory/memory.max_usage_in_bytes"]),
  }));
} finally {
  await app.close();
  await pool.end();
}
