vi.mock("@vakwen/config", async (importOriginal) => {
  const original = await importOriginal<typeof import("@vakwen/config")>();
  return {
    ...original,
    Env: {
      ...original.Env,
      AUTH_MODE: "dev_bypass",
      getDatabaseUrl: () => process.env.POSTGRES_TEST_DB_URL ?? process.env.DB_URL ?? original.Env.getDatabaseUrl(),
      getRedisUrl: () => process.env.POSTGRES_TEST_REDIS_URL ?? process.env.REDIS_URL ?? original.Env.getRedisUrl(),
    },
  };
});

import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { redisQuotaStore } from "../../src/lib/requestQuota.js";
import * as persistenceFactory from "../../src/persistence/index.js";
import { PostgresPersistence } from "../../src/persistence/postgres.js";
import { buildApp } from "../../src/app.js";
import type { CapitalReductionPreviewDto, CapitalReductionTradePreviewDto } from "@vakwen/shared-types";
import { createTransaction } from "../../src/services/portfolio.js";
import { capitalReductionInput, confirmation, postCapitalReduction, seedCapitalReductionHolding } from "../helpers/capitalReductionFixtures.js";
import { verifyPointsRollout } from "../helpers/pointsRollout.js";
import { seedLegacyPortfolio, verifyHistoricalWalletRebuild, verifyUpgradedPortfolio, verifyPointsRecovery } from "../helpers/pointsUpgrade.js";
import { loadMigrationManifest } from "../../src/persistence/migrationManifest.js";
import {
  verifyBrokerGrossReplay, verifyPointsPurchase, verifySplitPurchase, verifyRedemptions, verifyFundingRecompute, verifyFundingAmendment, verifyFundedDraft,
  verifyBackdatedSellReplayCommit,
  verifyDecreasingActionSellRace,
  verifyIncreasingActionSellRace,
  verifyInvalidReplayWriterRollback,
  verifyLockedReplayQueuesNewerWriter,
  verifyMcpMaintenanceReplayQueuesNewerWriter,
  verifyPostedMutationRebuildQueuesNewerWriter,
  verifyStockDividendCreationSellRace,
  verifyStockDividendUpdateSellRace,
} from "../helpers/transactionAtomicityAcceptance.js";

const databaseUrl = process.env.POSTGRES_TEST_DB_URL ?? process.env.DB_URL;
const redisUrl = process.env.POSTGRES_TEST_REDIS_URL ?? process.env.REDIS_URL;
const runPostgresIntegration = process.env.RUN_POSTGRES_INTEGRATION === "1";
const managedCiStack = process.env.VAKWEN_MANAGED_CI_STACK === "1";
const currentDir = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(currentDir, "../../../../db/migrations");
const migrationManifestPromise = loadMigrationManifest(migrationsDir);

if (runPostgresIntegration && !managedCiStack) {
  throw new Error(
    "RUN_POSTGRES_INTEGRATION=1 must be executed via npm run test:integration:full:host or "
      + "npm run test:integration:full:container so the DB/Redis stack is managed automatically.",
  );
}

const describePostgres = runPostgresIntegration && databaseUrl && redisUrl ? describe : describe.skip;

async function resetDatabase(): Promise<void> {
  const pool = new Pool({ connectionString: databaseUrl });
  const client = await pool.connect();
  try {
    await client.query("DROP SCHEMA IF EXISTS market_data CASCADE");
    await client.query("DROP SCHEMA IF EXISTS public CASCADE");
    await client.query("CREATE SCHEMA public");
    await client.query("GRANT ALL ON SCHEMA public TO public");
  } finally {
    client.release();
    await pool.end();
  }
}

async function applyBaselineMigration(): Promise<void> {
  const manifest = await migrationManifestPromise;
  if (!manifest.baselineMigration) throw new Error("expected a baseline migration for managed Postgres tests");
  const pool = new Pool({ connectionString: databaseUrl });
  const client = await pool.connect();
  try {
    await client.query(await fs.readFile(path.join(migrationsDir, manifest.baselineMigration), "utf8"));
  } finally {
    client.release();
    await pool.end();
  }
}

describePostgres("points migration and rollout", () => {
  it("legacy fractional settlement and FX: upgrade and rebuild twice → reconcile daily cash, basis and realized gain", async () => {
    await resetDatabase();
    const pool = new Pool({ connectionString: databaseUrl });
    try {
      await verifyHistoricalWalletRebuild({ pool, options: { databaseUrl: databaseUrl!, redisUrl: redisUrl! } }, migrationsDir);
    } finally { await pool.end(); }
  });

  it("disposable legacy portfolio: migrate through 130 → post, correct, recover and reload", async () => {
    await resetDatabase();
    const pool = new Pool({ connectionString: databaseUrl });
    const options = { databaseUrl: databaseUrl!, redisUrl: redisUrl! };
    const fixture = { pool, options };
    try {
      const before = await seedLegacyPortfolio(fixture, migrationsDir);
      await verifyUpgradedPortfolio(fixture, before);
      // Use the upgraded store directly with the in-process HTTP and MCP adapters.
      const persistence = new PostgresPersistence({ ...options, poolMax: 1 });
      const factory = vi.spyOn(persistenceFactory, "createPersistence").mockReturnValueOnce(persistence);
      const app = await buildApp({ registerWorkers: false }).finally(() => factory.mockRestore());
      expect(app.persistence).toBe(persistence);
      const replica = new PostgresPersistence(options);
      const ids = await verifyPointsRollout(app, replica).finally(async () => {
        await replica.close();
        await app.close();
      });
      const restarted = new PostgresPersistence(options);
      try {
        expect(await restarted.getRewardFundingPolicy()).toMatchObject({ mode: "selected", ownerIds: [] });
      } finally { await restarted.close(); }
      await verifyPointsRecovery(fixture, ids);
    } finally { await pool.end(); }
  });
});

describePostgres("transaction atomicity acceptance (Postgres)", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeEach(async () => {
    await resetDatabase();
    await applyBaselineMigration();
    // Match the fresh database per case without sharing the same user's Redis quota across tests.
    const namespace = randomUUID();
    const quota = redisQuotaStore(redisUrl!);
    app = await buildApp({
      quotaStore: {
        take: (key, limit, windowMs) => quota.take(namespace + ":" + key, limit, windowMs),
        close: () => quota.close!(),
      },
      persistenceBackend: "postgres",
      postgresPoolMax: 1,
      registerWorkers: false,
    });
  });

  afterEach(async () => {
    if (app) await app.close();
  });

  it("draft payment: clear, correct and retry a failed posting → reload one settlement", async () => {
    await verifyFundedDraft(app);
  });

  it("funding amendment: confirm cash → points → cash with one settlement per approved state", async () => {
    await verifyFundingAmendment(app);
  });

  it("fee recompute: exclude confirmed funding → update ordinary fees and retain one zero through replay", async () => {
    await verifyFundingRecompute(app);
  });

  it("multiple redemptions: preview → post → replay retains line attribution and aggregate evidence", async () => {
    await verifyRedemptions(app);
  });

  it("split purchase: post → reload → replay → sell retains exact debit and contribution", async () => {
    await verifySplitPurchase(app);
  });

  it("external points: post → reload → full save → replay retains one zero settlement", async () => {
    await verifyPointsPurchase(app);
  });

  it("cash purchase: broker gross → reload → replay → sale preserves cost and legacy debit", async () => {
    await verifyBrokerGrossReplay(app);
  });

  it("serializes a quantity-increasing position action before a competing SELL", async () => {
    await verifyIncreasingActionSellRace(app);
  });

  it("serializes a quantity-decreasing position action before rejecting a competing SELL", async () => {
    await verifyDecreasingActionSellRace(app);
  });

  it("atomically persists the complete replay when a valid backdated SELL reallocates a later SELL", async () => {
    await verifyBackdatedSellReplayCommit(app);
  });

  it("serializes stock-dividend creation before a competing SELL with a single-client pool", async () => {
    await verifyStockDividendCreationSellRace(app);
  });

  it("serializes stock-dividend receipt updates before a competing SELL with a single-client pool", async () => {
    await verifyStockDividendUpdateSellRace(app);
  });

  it("rolls back an invalid scoped writer and reuses the single client for the next queued writer", async () => {
    await verifyInvalidReplayWriterRollback(app);
  });

  it("queues a newer writer behind source-read replay while using a single-client pool", async () => {
    await verifyLockedReplayQueuesNewerWriter(app);
  });

  it("queues a newer write behind MCP maintenance replay with a single-client pool", async () => {
    await verifyMcpMaintenanceReplayQueuesNewerWriter(app);
  });

  it("queues a newer write behind synchronous posted-mutation rebuild with a single-client pool", async () => {
    await verifyPostedMutationRebuildQueuesNewerWriter(app);
  });
  it("[single-client owner capital]: public preview/confirm/retry → real authorization and financial publication without a nested pool checkout", async () => {
    const { accountId } = await seedCapitalReductionHolding(app.persistence);
    const before = structuredClone((await app.persistence.loadStore("user-1")).accounting), started = Date.now();
    const previewResponse = await app.inject({ method: "POST", url: "/portfolio/capital-reductions/preview", payload: capitalReductionInput(accountId) });
    expect(previewResponse.statusCode, previewResponse.body).toBe(200);
    const preview = previewResponse.json<CapitalReductionPreviewDto>(); expect(preview.blockers).toEqual([]);
    const afterPreview = (await app.persistence.loadStore("user-1")).accounting;
    expect(afterPreview.facts.tradeEvents).toEqual(before.facts.tradeEvents); expect(afterPreview.facts.cashLedgerEntries).toEqual(before.facts.cashLedgerEntries); expect(afterPreview.projections).toEqual(before.projections);
    const posted = await app.inject({ method: "POST", url: "/portfolio/capital-reductions/confirm", payload: confirmation(preview) }); expect(posted.statusCode, posted.body).toBe(200);
    expect(posted.json()).toMatchObject({ revision: 1, calculation: { wholeQuantity: 542, wholeCostAmount: 25418.69 } });
    const retry = await app.inject({ method: "POST", url: "/portfolio/capital-reductions/confirm", payload: confirmation(preview) }); expect(retry.statusCode, retry.body).toBe(200); expect(retry.json().id).toBe(posted.json().id);
    expect((await app.persistence.loadStore("user-1")).accounting.facts.capitalReductions!.actions).toHaveLength(1);
    expect(Date.now() - started).toBeLessThan(5000);
  }, 15000);
  it("[single-client direct trade]: material preview proof → owner authorization commits reserved trade and exact retry without deadlock", async () => {
    await app.persistence.upsertInstruments("user-1", [{ ticker: "SYNTH", type: "STOCK", marketCode: "TW", name: "Synthetic One Client Trade" }]);
    const store = await app.persistence.loadStore("user-1"), accountId = store.accounts[0]!.id;
    createTransaction(store, "user-1", { id: "synthetic-one-client-original", accountId, ticker: "SYNTH", marketCode: "TW", type: "BUY", quantity: 6, unitPrice: 100, priceCurrency: "TWD", tradeDate: "2026-01-02", commissionAmount: 0, taxAmount: 0, isDayTrade: false }); await app.persistence.saveStore(store);
    const capital = capitalReductionInput(accountId, { confirmedWholeQuantity: 3 }); capital.announcement = { ...capital.announcement, ratioNumerator: "1", ratioDenominator: "2", repaymentPerOldShare: "10" }; await postCapitalReduction(app.persistence, capital);
    const input = { accountId, ticker: "SYNTH", marketCode: "TW", type: "BUY", quantity: 1, unitPrice: 1, priceCurrency: "TWD", tradeDate: "2026-01-01", commissionAmount: 0, taxAmount: 0, isDayTrade: false }, started = Date.now();
    const response = await app.inject({ method: "POST", url: "/portfolio/transactions/preview", payload: input }); expect(response.statusCode, response.body).toBe(200);
    const preview = response.json<CapitalReductionTradePreviewDto>(); expect(preview.dependentCapitalReductions).toHaveLength(1); expect(preview.dependentCapitalReductions[0]!.after.calculation).toMatchObject({ wholeCostAmount: 455.14, fractionalCostAmount: 75.86 });
    const payload = { ...input, capitalReductionPreviewId: preview.previewId, capitalReductionDependencyDigest: preview.capitalReductionDependencyDigest, capitalReductionConfirmationDigest: preview.confirmationDigest };
    const posted = await app.inject({ method: "POST", url: "/portfolio/transactions", headers: { "idempotency-key": "synthetic-single-client-proof" }, payload }); expect(posted.statusCode, posted.body).toBe(200);
    const retry = await app.inject({ method: "POST", url: "/portfolio/transactions", headers: { "idempotency-key": "synthetic-single-client-proof" }, payload }); expect(retry.statusCode, retry.body).toBe(200); expect(retry.json().id).toBe(posted.json().id);
    expect((await app.persistence.loadStore("user-1")).accounting.facts.tradeEvents).toHaveLength(2); expect(Date.now() - started).toBeLessThan(5000);
  }, 15000);
  it("[single-client delegated permission]: real capability revoked before confirm → prompt403/no writes, restore capability → same reviewed action commits", async () => {
    const { accountId } = await seedCapitalReductionHolding(app.persistence);
    const actor = await app.persistence.resolveOrCreateUser("google", "synthetic-one-client-delegate", { email: "synthetic-one-client-delegate@example.test" }, { role: "viewer" });
    const share = await app.persistence.createShareGrant({ ownerUserId: "user-1", granteeUserId: actor.userId, auditInput: { actorUserId: "user-1" } });
    await app.persistence.setShareCapabilities({ shareId: share.id, capabilities: ["portfolio:mcp_read", "transaction:write"], grantedByUserId: "user-1" });
    const headers = { "x-user-id": actor.userId, "x-user-role": "viewer", "x-context-user-id": "user-1" };
    const previewResponse = await app.inject({ method: "POST", url: "/portfolio/capital-reductions/preview", headers, payload: capitalReductionInput(accountId) }); expect(previewResponse.statusCode, previewResponse.body).toBe(200);
    const preview = previewResponse.json<CapitalReductionPreviewDto>(); expect(preview.blockers).toEqual([]);
    await app.persistence.setShareCapabilities({ shareId: share.id, capabilities: ["portfolio:mcp_read"], grantedByUserId: "user-1" });
    const before = structuredClone((await app.persistence.loadStore("user-1")).accounting), started = Date.now();
    const denied = await app.inject({ method: "POST", url: "/portfolio/capital-reductions/confirm", headers, payload: confirmation(preview) }); expect(denied.statusCode, denied.body).toBe(403); expect(Date.now() - started).toBeLessThan(5000);
    expect((await app.persistence.loadStore("user-1")).accounting).toEqual(before);
    await app.persistence.setShareCapabilities({ shareId: share.id, capabilities: ["portfolio:mcp_read", "transaction:write"], grantedByUserId: "user-1" });
    const posted = await app.inject({ method: "POST", url: "/portfolio/capital-reductions/confirm", headers, payload: confirmation(preview) }); expect(posted.statusCode, posted.body).toBe(200);
    expect(posted.json().revisions[0].actorId).toBe(actor.userId); expect((await app.persistence.loadStore(actor.userId)).accounting.facts.tradeEvents).toHaveLength(0);
  }, 15000);

});
