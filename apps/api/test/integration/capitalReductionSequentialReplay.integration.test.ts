import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CapitalReductionInputDto, CapitalReductionPreviewDto, CapitalReductionDependentChangeDto, PostedTransactionMutationPreviewDto } from "@vakwen/shared-types";
import { buildApp } from "../../src/app.js";
import { createTransaction } from "../../src/services/portfolio.js";
import { previewCapitalReduction, confirmCapitalReduction, retryCapitalReductionGeneration } from "../../src/services/capitalReduction.js";
import { commitPositionReplay } from "../../src/services/replayPositionHistory.js";
import { capitalReductionInput, confirmation, ownerContext, postCapitalReduction, amendInput } from "../helpers/capitalReductionFixtures.js";

function eventInput(event: "A" | "B", quantity: number): CapitalReductionInputDto {
  const input = capitalReductionInput("acc-1", { confirmedWholeQuantity: quantity, evidenceReference: `synthetic-delivery-${event}` });
  input.announcement = { ...input.announcement, eventId: `synthetic-event-${event}`, officialReference: `synthetic-source-${event}`, ratioNumerator: "1", ratioDenominator: "2", repaymentPerOldShare: "10" };
  if (event === "B") input.announcement = { ...input.announcement, reductionDate: "2026-03-01", suspensionStartDate: "2026-03-02", suspensionEndDate: "2026-03-05", exchangeRecordDate: "2026-03-04", conversionDate: "2026-03-06", scheduledPaymentDate: "2026-03-10" };
  return input;
}

describe("sequential capital reduction derived effects", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  beforeEach(async () => { app = await buildApp({ persistenceBackend: "memory" }); await app.persistence.upsertInstruments("user-1", [{ ticker: "SYNTH", type: "STOCK", marketCode: "TW", name: "Synthetic Sequential Stock" }]); });
  afterEach(async () => { await app.close(); });
  async function seedBuy(quantity = 6) {
    const store = await app.persistence.loadStore("user-1");
    createTransaction(store, "user-1", { id: "synthetic-original-buy", accountId: "acc-1", ticker: "SYNTH", marketCode: "TW", quantity, unitPrice: 100, priceCurrency: "TWD", tradeDate: "2026-01-02", type: "BUY", commissionAmount: 0, taxAmount: 0, isDayTrade: false });
    await app.persistence.saveStore(store);
  }
  async function pair(settled = false) {
    await seedBuy(); const inputA = eventInput("A", 3), inputB = eventInput("B", 1);
    const actionA = await postCapitalReduction(app.persistence, inputA);
    if (settled) inputB.fractionSettlement = { id: "synthetic-B-fraction", evidenceReference: "synthetic-B-fraction-proof", receivedDate: "2026-03-12", grossAmount: 200, processingFeeAmount: 0, feeOffsetAmount: 0, cashAmount: 200, feeCashPaidAmount: 0 };
    const actionB = await postCapitalReduction(app.persistence, inputB);
    expect(actionA.calculation).toMatchObject({ wholeQuantity: 3, wholeCostAmount: 540, fractionalCostAmount: 0, grossRepaymentAmount: 60 });
    expect(actionB.calculation).toMatchObject({ wholeQuantity: 1, wholeCostAmount: 340, fractionalCostAmount: 170, grossRepaymentAmount: 30 });
    await retryCapitalReductionGeneration(app.persistence, ownerContext(), actionA.id); await retryCapitalReductionGeneration(app.persistence, ownerContext(), actionB.id);
    return { inputA, inputB, actionA, actionB };
  }
  function changeFor(preview: CapitalReductionPreviewDto, actionId: string): CapitalReductionDependentChangeDto {
    expect(preview.capitalReductionDependencyDigest).toMatch(/^[a-f0-9]{64}$/);
    const change = preview.dependentCapitalReductions?.find(row => row.actionId === actionId); expect(change).toBeDefined(); return change!;
  }
  it.each(["pending", "settled"])("[REVIEW-F02]: amend A before %s B → dependent preview, immutable sources, exact costs and no repeated cash", async fractionalState => {
    const { inputA, actionA, actionB } = await pair(fractionalState === "settled");
    const before = structuredClone(await app.persistence.loadStore("user-1"));
    const priorB = before.accounting.facts.capitalReductions!.actions.find(row => row.id === actionB.id)!;
    expect(priorB.generation.status).toBe("current");
    const amendment = amendInput(actionA, { operation: "AMEND", announcement: { ...inputA.announcement, version: 2, repaymentPerOldShare: "20" } });
    const preview = await previewCapitalReduction(app.persistence, ownerContext(), amendment); expect(preview.blockers).toEqual([]);
    const change = changeFor(preview, actionB.id);
    expect(change).toMatchObject({ accountId: "acc-1", ticker: "SYNTH", eventId: "synthetic-event-B", sourceRevision: actionB.revision, announcementVersion: 1, cashDeltaAmount: 0, feeDeltaAmount: 0 });
    expect(change.before.calculation).toMatchObject({ wholeCostAmount: 340, fractionalCostAmount: 170 });
    expect(change.after.calculation).toMatchObject({ wholeCostAmount: 300, fractionalCostAmount: 150 });
    expect(change.afterDerivationRevision).toBeGreaterThan(change.beforeDerivationRevision); expect(change.afterSourceDigest).not.toBe(change.beforeSourceDigest);
    expect(change.evidenceReferences).toContain("synthetic-delivery-B");
    if (fractionalState === "settled") { expect(change.receiptIds).toContain("synthetic-B-fraction"); expect(change.before.reconciliation.fractionalRealizedAmount).toBe(30); expect(change.after.reconciliation.fractionalRealizedAmount).toBe(50); }
    const confirmed = await confirmCapitalReduction(app.persistence, ownerContext(), confirmation(preview));
    expect(confirmed.id).toBe(actionA.id); expect(confirmed.revisions.at(-1)!.dependentCapitalReductions).toContainEqual(change);
    const after = await app.persistence.loadStore("user-1"), nextB = after.accounting.facts.capitalReductions!.actions.find(row => row.id === actionB.id)!;
    expect(after.accounting.projections.holdings.find(row => row.ticker === "SYNTH")).toMatchObject({ quantity: 1, costBasisAmount: 300 });
    expect(nextB.calculation).toMatchObject({ wholeCostAmount: 300, fractionalCostAmount: 150, remainingCostAmount: 450, grossRepaymentAmount: 30 });
    expect(nextB.revision).toBe(priorB.revision); expect(nextB.revisions).toEqual(priorB.revisions); expect(nextB.generation.status).toBe("stale");
    expect(nextB.derivation).toMatchObject({ revision: change.afterDerivationRevision, sourceDigest: change.afterSourceDigest });
    expect(120 + 30 + nextB.calculation.wholeCostAmount + nextB.calculation.fractionalCostAmount).toBe(600);
    if (fractionalState === "settled") expect(nextB.reconciliation).toMatchObject({ fractionalRealizedAmount: 50, cashAmount: 200, feeAmount: 0 });
    const cashComponents = (rows: typeof before.accounting.facts.cashLedgerEntries) => rows.map(row => Object.fromEntries(Object.entries(row).filter(([key]) => key !== "bookedAt")));
    expect(cashComponents(after.accounting.facts.cashLedgerEntries)).toEqual(cashComponents(before.accounting.facts.cashLedgerEntries));
    const retry = await confirmCapitalReduction(app.persistence, ownerContext(), confirmation(preview)); expect(retry.id).toBe(actionA.id); expect(retry.revision).toBe(2);
    await retryCapitalReductionGeneration(app.persistence, ownerContext(), actionA.id);
    const generated = structuredClone((await app.persistence.loadStore("user-1")).accounting.facts.capitalReductions!);
    expect(generated.actions.every(row => row.generation.status === "current")).toBe(true);
    await commitPositionReplay(app.persistence, "user-1", "acc-1", "SYNTH", { marketCode: "TW" });
    const repeated = (await app.persistence.loadStore("user-1")).accounting.facts.capitalReductions!;
    expect(repeated.replayAudits).toEqual(generated.replayAudits); expect(repeated.actions.map(row => row.derivation)).toEqual(generated.actions.map(row => row.derivation));
    expect(repeated.actions.map(row => row.generation)).toEqual(generated.actions.map(row => row.generation));
  });
  it("[REVIEW-F02 backdated]: original7-share B then insert A6/7 → valid B3 shares and cost700 conserved", async () => {
    await seedBuy(7); const originalB = await postCapitalReduction(app.persistence, eventInput("B", 3));
    expect(originalB.calculation).toMatchObject({ wholeCostAmount: 540, fractionalCostAmount: 90, grossRepaymentAmount: 70 });
    const inputA = eventInput("A", 6); inputA.announcement.ratioNumerator = "6"; inputA.announcement.ratioDenominator = "7";
    const preview = await previewCapitalReduction(app.persistence, ownerContext(), inputA); expect(preview.blockers).toEqual([]);
    expect(changeFor(preview, originalB.id).after.calculation).toMatchObject({ wholeQuantity: 3, wholeCostAmount: 570, fractionalCostAmount: 0, grossRepaymentAmount: 60 });
    await confirmCapitalReduction(app.persistence, ownerContext(), confirmation(preview));
    const store = await app.persistence.loadStore("user-1"), nextB = store.accounting.facts.capitalReductions!.actions.find(row => row.id === originalB.id)!;
    expect(nextB.revisions).toEqual(originalB.revisions); expect(nextB.calculation.wholeCostAmount).toBe(570); expect(nextB.reconciliation.fractionalStatus).toBe("NONE");
    expect(70 + 60 + nextB.calculation.wholeCostAmount).toBe(700);
    expect(store.accounting.projections.holdings.find(row => row.ticker === "SYNTH")).toMatchObject({ quantity: 3, costBasisAmount: 570 });
  });
  it("[REVIEW-F02 trade mutation]: prior buy price110 through public preview/confirm → both action projections rederive", async () => {
    const { actionA, actionB } = await pair(); const before = structuredClone(await app.persistence.loadStore("user-1"));
    const response = await app.inject({ method: "POST", url: "/portfolio/transactions/mutations/update-preview", payload: { reason: "Synthetic prior cost correction", items: [{ transactionId: "synthetic-original-buy", patch: { unitPrice: 110, feeOverrideMode: "preserve_recorded" } }] } });
    expect(response.statusCode, response.body).toBe(200); const preview = response.json<PostedTransactionMutationPreviewDto>(); expect(preview.blockers).toEqual([]);
    expect(preview.dependentCapitalReductions?.find(row => row.actionId === actionB.id)?.after.calculation).toMatchObject({ wholeCostAmount: 380, fractionalCostAmount: 190 });
    const confirm = await app.inject({ method: "POST", url: `/portfolio/transactions/mutations/previews/${preview.previewId}/confirm`, payload: { previewVersion: preview.previewVersion, operation: preview.operation, fingerprint: preview.fingerprint, confirmationSummary: preview.confirmationSummary, confirmationDigest: preview.confirmationDigest } });
    expect(confirm.statusCode, confirm.body).toBe(200);
    const store = await app.persistence.loadStore("user-1"), actions = store.accounting.facts.capitalReductions!.actions;
    expect(actions.find(row => row.id === actionA.id)!.calculation.wholeCostAmount).toBe(600);
    expect(actions.find(row => row.id === actionB.id)!.calculation).toMatchObject({ wholeCostAmount: 380, fractionalCostAmount: 190 });
    expect(actions.map(row => row.revisions)).toEqual(before.accounting.facts.capitalReductions!.actions.map(row => row.revisions));
    expect(60 + 30 + 380 + 190).toBe(660);
  });
  it.each(["delivery", "settlement", "cost"])("[REVIEW-F02 invalid dependent %s]: actionable preview blocker → no source, cash, audit or projection mutation", async conflict => {
    const { inputA, actionA, actionB } = await pair(conflict === "settlement");
    const before = structuredClone((await app.persistence.loadStore("user-1")).accounting);
    const amendment = amendInput(actionA, { operation: "AMEND", confirmedWholeQuantity: conflict === "delivery" ? 1 : conflict === "settlement" ? 2 : 3, announcement: { ...inputA.announcement, version: 2, ratioNumerator: "1", ratioDenominator: conflict === "delivery" ? "6" : conflict === "settlement" ? "3" : "2", repaymentPerOldShare: conflict === "cost" ? "96" : "10" } });
    const preview = await previewCapitalReduction(app.persistence, ownerContext(), amendment);
    expect(preview.blockers).toEqual(expect.arrayContaining([expect.objectContaining({ code: "capital_reduction_dependent_conflict", message: expect.stringContaining("synthetic-event-B") })]));
    await expect(confirmCapitalReduction(app.persistence, ownerContext(), confirmation(preview))).rejects.toMatchObject({ statusCode: 409 });
    const after = (await app.persistence.loadStore("user-1")).accounting;
    expect(after.projections).toEqual(before.projections); expect(after.facts.tradeEvents).toEqual(before.facts.tradeEvents); expect(after.facts.positionActions).toEqual(before.facts.positionActions); expect(after.facts.cashLedgerEntries).toEqual(before.facts.cashLedgerEntries);
    expect(after.facts.capitalReductions!.actions).toEqual(before.facts.capitalReductions!.actions); expect(after.facts.capitalReductions!.replayAudits).toEqual(before.facts.capitalReductions!.replayAudits);
    expect(after.facts.capitalReductions!.actions.find(row => row.id === actionB.id)!.revision).toBe(1);
  });
});
