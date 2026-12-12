import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../../src/app.js";
import { routeError } from "../../src/lib/routeError.js";
import { MemoryPersistence } from "../../src/persistence/memory.js";
import { executeReplayRun } from "../../src/services/mcpPortfolioMaintenance.js";
import { seedSequentialCapitalReductionFixture } from "../helpers/capitalReductionFixtures.js";

describe("maintenance snapshot publication retry contract", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  beforeEach(async () => { app = await buildApp({ persistenceBackend: "memory" }); });
  afterEach(async () => { await app.close(); });

  it.each(["retryable then success", "nonretryable failure", "obsolete without retryability", "retryable exhaustion"] as const)("[maintenance %s]: real persisted run and guarded publisher → bounded honest status without repeated financial source", async scenario => {
    const fixture = await seedSequentialCapitalReductionFixture(app.persistence);
    (app.persistence as MemoryPersistence)._seedDailyBars([["2026-01-02", 100], ["2026-02-09", 60.25], ["2026-03-09", 120.5]].map(([date, price]) => ({ ticker: "SYNTH", marketCode: "TW" as const, barDate: String(date), open: Number(price), high: Number(price), low: Number(price), close: Number(price), volume: 100, source: "synthetic", quality: "full_bar" as const, ingestedAt: `${date}T06:00:00Z` })));
    const now = new Date().toISOString(), runId = `synthetic-maintenance-${scenario.replaceAll(" ", "-")}`, previewId = `${runId}-preview`;
    const scope = { accountId: fixture.accountId, accountName: "Synthetic Maintenance", ticker: "SYNTH", marketCode: "TW" as const };
    await app.persistence.saveMcpReplayPreview({ id: previewId, sessionUserId: "user-1", portfolioContextUserId: "user-1", scopes: [scope], warnings: [], confirmationSummary: "Synthetic persisted maintenance review", confirmationDigest: "a".repeat(64), expiresAt: "2099-01-01T00:00:00Z", createdAt: now });
    await app.persistence.createMcpReplayRun({ id: runId, previewId, sessionUserId: "user-1", portfolioContextUserId: "user-1", status: "queued", createdAt: now, startedAt: null, finishedAt: null, scopes: [{ ...scope, status: "pending", errorMessage: null, replayedTradeCount: null, snapshotGenerationRunId: null, earliestReplayDate: "2026-01-02", updatedAt: now }] });
    const before = structuredClone(await app.persistence.loadStore("user-1"));
    const originalLock = app.persistence.withTransactionWriteLock.bind(app.persistence);
    let attempts = 0;
    app.persistence.withTransactionWriteLock = (async (owner, execute) => originalLock(owner, writer => execute({ ...writer, commitCapitalReductionGeneration: async (userId, batch) => {
      // The worker's scoped publication has this range; its later wallet-only
      // refresh is a separate real publication and is deliberately not faulted.
      if ("replacement" in batch && batch.fromDate === "2026-01-02") {
        attempts++;
        if (scenario === "nonretryable failure") throw routeError(500, "synthetic_generation_failure", "Synthetic nonretryable publication failure");
        if (scenario === "obsolete without retryability") throw routeError(409, "snapshot_generation_obsolete", "Synthetic obsolete publication without retry permission");
        if (scenario === "retryable exhaustion" || attempts === 1) throw routeError(409, "snapshot_generation_obsolete", "Synthetic superseded snapshot publication", { retryable: true });
      }
      return writer.commitCapitalReductionGeneration(userId, batch);
    } }))) as typeof app.persistence.withTransactionWriteLock;
    try { await executeReplayRun(app, "user-1", runId); }
    finally { app.persistence.withTransactionWriteLock = originalLock; }

    const success = scenario === "retryable then success", run = await app.persistence.getMcpReplayRun(runId);
    expect(attempts).toBe(success ? 2 : scenario === "retryable exhaustion" ? 3 : 1);
    expect(run).toMatchObject({ id: runId, status: success ? "completed" : "failed", scopes: [expect.objectContaining({ status: success ? "succeeded" : "failed" })] });
    expect(run!.finishedAt).toEqual(expect.any(String));
    if (success) expect(run!.scopes[0]!.snapshotGenerationRunId).toEqual(expect.any(String));
    else { expect(run!.scopes[0]!.snapshotGenerationRunId).toBeNull(); expect(run!.scopes[0]!.errorMessage).toContain(scenario === "nonretryable failure" ? "nonretryable" : scenario === "obsolete without retryability" ? "without retry permission" : "superseded"); }
    const after = await app.persistence.loadStore("user-1");
    expect(after.accounting.facts.tradeEvents).toEqual(before.accounting.facts.tradeEvents);
    expect(after.accounting.facts.cashLedgerEntries).toEqual(before.accounting.facts.cashLedgerEntries);
    expect(after.accounting.facts.positionActions).toEqual(before.accounting.facts.positionActions);
    expect(after.accounting.facts.dividendLedgerEntries).toEqual(before.accounting.facts.dividendLedgerEntries);
    expect(after.accounting.projections).toEqual(before.accounting.projections);
    expect(after.accounting.facts.capitalReductions!.actions.map(action => [action.revisions, action.calculation, action.derivation])).toEqual(before.accounting.facts.capitalReductions!.actions.map(action => [action.revisions, action.calculation, action.derivation]));
    expect(after.accounting.facts.capitalReductions!.replayAudits).toEqual(before.accounting.facts.capitalReductions!.replayAudits);
    expect(after.accounting.facts.capitalReductions!.actions.every(action => action.generation.status === (success ? "current" : "failed"))).toBe(true);
    if (!success) expect(after.accounting.facts.capitalReductions!.actions.every(action => action.generation.retryable)).toBe(true);
  });
});
