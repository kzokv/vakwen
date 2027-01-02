import { setRewardFunding } from "../helpers/rewardFunding.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildApp } from "../../src/app.js";
import { draftContext } from "../helpers/draftContext.js";
import { createTransactionDraftBatch, getTransactionDraftBatchComponent, preflightTransactionDraftCandidates } from "../../src/services/mcpDrafts.js";
import {
  postTransactionDraftRowsByName, updateTransactionDraftRowsByName, getTransactionDraftPostingPreviewByName,
} from "../../src/services/mcpNameTools.js";

let app: Awaited<ReturnType<typeof buildApp>>;
const deps = () => ({ app, requestContext: draftContext(app), tradingCalendar: app.tradingCalendarCache });
const batchLabel = "Synthetic orders";
const buy = { rowNumber: 1, recordType: "trade", type: "BUY", ticker: "2330", accountName: "Main",
  quantity: 37, unitPrice: 27.05, tradeDate: "2026-01-06", commissionAmount: 1, taxAmount: 0, brokerGrossAmount: 1000,
  pointsFunding: { currency: "TWD", evidence: "USER_INSTRUCTION", cashAmount: 0 } } as const;

beforeEach(async () => {
  app = await buildApp({ persistenceBackend: "memory", seedMemoryCatalog: true, registerWorkers: false });
  await app.persistence.ensureDevBypassUser();
  await setRewardFunding(app.persistence);
  await app.persistence.saveAiConnectorPolicySettings({ groupToggles: { write: true } });
  const store = await app.persistence.loadStore("user-1");
  const main = store.accounts[0]!;
  store.feeProfiles.push({ ...store.feeProfiles.find(f => f.id === main.feeProfileId)!, id: "second-fees", accountId: "second" });
  store.accounts.push({ ...main, id: "second", feeProfileId: "second-fees", name: "Second" });
  await app.persistence.saveStore(store);
});
afterEach(async () => {
  await app.close();
});

it("funded draft: revoke after preflight → no batch, rows or notification are published", async () => {
  const db = app.persistence;
  const read = db.getRewardFundingPolicy.bind(db);
  vi.spyOn(db, "getRewardFundingPolicy").mockImplementationOnce(async () => {
    const approved = await read();
    await setRewardFunding(db, []);
    return approved;
  });
  const notify = vi.spyOn(db, "createNotification");
  await expect(createTransactionDraftBatch(deps(), { sourceLabel: batchLabel, candidates: [buy] }))
    .rejects.toMatchObject({ code: "points_disabled" });
  expect(await db.listAiTransactionDraftBatchesForOwner("user-1")).toEqual([]);
  expect(notify).not.toHaveBeenCalled();
});

it("mixed draft: revoke funding → preserve the widget selection and allow independent cash edits", async () => {
  const { batch } = await createTransactionDraftBatch(deps(), {
    sourceLabel: batchLabel, candidates: [buy, { ...buy, rowNumber: 2, accountName: "Second", pointsFunding: undefined }],
  });
  const load = async () => (await getTransactionDraftBatchComponent(deps(), { batchId: batch.id })).widget;
  const enabled = await load();
  expect(enabled.permissions.canFund).toBe(true);
  await setRewardFunding(app.persistence, []);
  const revoked = await load();
  expect(revoked.permissions.canFund).toBe(false);
  expect(revoked.selectedRowIds).toEqual(enabled.selectedRowIds);
  expect(revoked.postingPreview).toBeNull();
  const edit = { batchLabel, rows: [{ rowNumber: 2, patch: { note: "Cash correction" } }] };
  const approval = await updateTransactionDraftRowsByName(deps(), edit);
  await updateTransactionDraftRowsByName(deps(), { ...edit, confirmationSummary: approval.confirmationSummary,
    confirmationDigest: approval.confirmationDigest });
  expect((await load()).rows[1]?.note).toBe("Cash correction");
});

it("named reward draft: change account → bind the approval and trade to the selected destination", async () => {
  await createTransactionDraftBatch(deps(), { sourceLabel: batchLabel, candidates: [buy] });
  const edit = { batchLabel, rows: [{ rowNumber: 1, patch: { accountName: "Second" } }] };
  await setRewardFunding(app.persistence, []);
  await expect(updateTransactionDraftRowsByName(deps(), edit)).rejects.toMatchObject({ code: "points_disabled" });
  await setRewardFunding(app.persistence);
  const approval = await updateTransactionDraftRowsByName(deps(), edit);
  await updateTransactionDraftRowsByName(deps(), { ...edit, confirmationSummary: approval.confirmationSummary,
    confirmationDigest: approval.confirmationDigest });
  const posting = await getTransactionDraftPostingPreviewByName(deps(), { batchLabel });
  expect(posting.preview.groups).toMatchObject([{ accountName: "Second", netCashImpactAmount: 0 }]);
  await postTransactionDraftRowsByName(deps(), { batchLabel, confirmationSummary: posting.confirmationSummary,
    confirmationDigest: posting.confirmationDigest, capitalReductionDependencyDigest: posting.preview.capitalReductionDependencyDigest,
    idempotencyKey: "named-reward-destination" });
  const { facts } = (await app.persistence.loadStore("user-1")).accounting;
  expect(facts.tradeEvents).toMatchObject([{ accountId: "second", feesSource: "SOURCE_PROVIDED" }]);
  expect(facts.cashLedgerEntries).toMatchObject([{ accountId: "second", amount: 0 }]);
});

it("reward draft: price exceeds posted precision → refuse edit before approval", async () => {
  const { batch } = await createTransactionDraftBatch(deps(), { sourceLabel: batchLabel, candidates: [buy] });
  const [row] = await app.persistence.listAiTransactionDraftRows(batch.id);
  const result = await app.inject({ method: "PATCH", url: "/ai/transaction-drafts/" + batch.id + "/rows/" + row!.id,
    payload: { expectedVersion: row!.version, patch: { quantity: 100, unitPrice: 10.004, brokerGrossAmount: null } } });
  expect(result.statusCode).toBe(400);
});

it("reward draft: incompatible currency → block only the affected row", async () => {
  const result = await preflightTransactionDraftCandidates(deps(), { candidates: [buy,
    { ...buy, rowNumber: 2, priceCurrency: "USD", tradeDate: "2026-01-07" }] });
  expect(result.rows).toMatchObject([{ state: "ready" }, { issues: [{ code: "currency_mismatch" }] }]);
});

it("bulk reward draft: review 21 broker amounts → quote grouped gross and contribution", async () => {
  const candidates = Array.from({ length: 21 }, (_, i) => ({ ...buy, rowNumber: i + 1,
    tradeDate: "2026-01-" + String(i + 5).padStart(2, "0"), bookingSequence: i + 1 }));
  await createTransactionDraftBatch(deps(), { sourceLabel: batchLabel, candidates });
  const review = await getTransactionDraftPostingPreviewByName(deps(), { batchLabel });
  expect(review.confirmationSummary).toContain("Main TWD");
  expect(review.confirmationSummary).toContain("gross buys 21000");
  expect(review.confirmationSummary).toContain("points 21021");
});

it("draft selectors: mismatch or ambiguous name → block booking and invalidate prior approval", async () => {
  await createTransactionDraftBatch(deps(), { sourceLabel: batchLabel, candidates: [buy] });
  const edit = { batchLabel, rows: [{ rowNumber: 1, patch: { accountName: "Second" } }] };
  const approval = await updateTransactionDraftRowsByName(deps(), edit);
  const conflicting = await preflightTransactionDraftCandidates(deps(), {
    candidates: [{ ...buy, accountId: "second" }],
  });
  expect(conflicting.rows[0]?.issues).toContainEqual(expect.objectContaining({ code: "account_mismatch" }));
  const store = await app.persistence.loadStore("user-1");
  store.accounts[0]!.name = "Second";
  await app.persistence.saveStore(store);
  const ambiguous = await preflightTransactionDraftCandidates(deps(), { candidates: [{ ...buy, accountName: "Second" }] });
  expect(ambiguous.rows[0]?.issues).toContainEqual(expect.objectContaining({ code: "ambiguous_account" }));
  await expect(updateTransactionDraftRowsByName(deps(), { ...edit, confirmationSummary: approval.confirmationSummary,
    confirmationDigest: approval.confirmationDigest })).rejects.toMatchObject({ code: "mcp_confirmation_stale" });
});

it("source fees: resubmit same charges with a payment edit → preserve source until deliberately cleared", async () => {
  const { batch } = await createTransactionDraftBatch(deps(), { sourceLabel: batchLabel, candidates: [buy] });
  const row = async () => (await app.persistence.listAiTransactionDraftRows(batch.id))[0]!;
  const update = async (patch: object) => {
    const next = await row();
    const response = await app.inject({ method: "PATCH", url: "/ai/transaction-drafts/" + batch.id + "/rows/" + next.id,
      payload: { expectedVersion: next.version, patch } });
    expect(response.statusCode, response.body).toBe(200);
    return row();
  };
  expect(await update({ commissionAmount: 1, taxAmount: 0, pointsFunding: { ...buy.pointsFunding, cashAmount: 101 } }))
    .toMatchObject({ feesSource: "SOURCE_PROVIDED" });
  expect(await update({ commissionAmount: null, taxAmount: null })).toMatchObject({ feesSource: "CALCULATED" });
});

it("draft preflight: reject currency and market conflicts → exclude invalid quantities from subsequent sales", async () => {
  const sale = { ...buy, pointsFunding: undefined, brokerGrossAmount: undefined, type: "SELL" as const };
  const result = await preflightTransactionDraftCandidates(deps(), { candidates: [
    { ...buy, marketCode: "US", ticker: "AAPL" },
    { ...buy, priceCurrency: "USD", rowNumber: 2 },
    { ...sale, priceCurrency: "USD", rowNumber: 3 },
    { ...sale, rowNumber: 4 },
    { ...buy, rowNumber: 5 },
  ] });
  expect(result.rows.map(row => row.issues.map(issue => issue.code))).toEqual([
    expect.arrayContaining(["trade_market_mismatch"]), ["currency_mismatch"], ["currency_mismatch"], ["negative_inventory"], [],
  ]);
});

it("named account change: collide with an unedited row → show blocker in approval preview", async () => {
  await createTransactionDraftBatch(deps(), { sourceLabel: batchLabel, candidates: [buy, { ...buy, rowNumber: 2, accountName: "Second" }] });
  const preview = await updateTransactionDraftRowsByName(deps(), {
    batchLabel, rows: [{ rowNumber: 2, patch: { accountName: "Main" } }],
  });
  expect(preview).toMatchObject({ rows: [{ state: "invalid", issues: [{ code: "ambiguous_same_day_order" }] }] });
});

it("ready named purchase: duplicate account name after review → reject both preview and stale posting", async () => {
  await createTransactionDraftBatch(deps(), { sourceLabel: batchLabel, candidates: [buy] });
  const approval = await getTransactionDraftPostingPreviewByName(deps(), { batchLabel });
  const store = await app.persistence.loadStore("user-1");
  store.accounts[1]!.name = "Main";
  await app.persistence.saveStore(store);
  await expect(getTransactionDraftPostingPreviewByName(deps(), { batchLabel })).rejects.toMatchObject({ code: "mcp_draft_preview_blocked" });
  await expect(postTransactionDraftRowsByName(deps(), { batchLabel, confirmationSummary: approval.confirmationSummary,
    confirmationDigest: approval.confirmationDigest, idempotencyKey: "ambiguous-destination" }))
    .rejects.toMatchObject({ code: "mcp_draft_preview_blocked" });
});
