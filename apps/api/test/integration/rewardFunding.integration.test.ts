import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { transactionPayload } from "../helpers/fixtures.js";
import { buildApp } from "../../src/app.js";

let app: Awaited<ReturnType<typeof buildApp>>;
const url = "/admin/settings/reward-funding";
const headers = { "x-user-id": "user-1", "x-user-role": "admin" };
const selected = { mode: "selected", ownerIds: ["user-1"], paused: false, version: 0 };
const access = async () => (await app.inject({ url: "/portfolio/reward-funding", headers })).json();
beforeEach(async () => {
  app = await buildApp({ persistenceBackend: "memory", registerWorkers: false });
  await app.persistence.ensureDevBypassUser();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await app.close();
});

it("reward policy: admin selects owner → audited, immediately effective and protected from stale saves", async () => {
  const initial = { ...selected, mode: "off", ownerIds: [] };
  expect((await app.inject({ url, headers })).json()).toEqual(initial);
  expect(await access()).toEqual({ canFund: false, canCorrect: false });
  const audit = vi.spyOn(app.persistence, "appendAuditLog");
  const save = () => app.inject({ url, headers, method: "PATCH", payload: selected });
  const next = { ...selected, version: 1 };
  expect((await save()).json()).toEqual(next);
  expect(audit).toHaveBeenCalledWith(expect.objectContaining({
    actorUserId: "user-1", action: "app_config_updated",
    metadata: { type: "value_change", before: { rewardFunding: initial }, after: { rewardFunding: next } },
  }));
  expect(await access()).toEqual({ canFund: true, canCorrect: true });
  expect((await save()).statusCode).toBe(409);
  audit.mockRejectedValueOnce(new Error("audit failure"));
  expect((await app.inject({ url, headers, method: "PATCH", payload: { ...next, paused: true } })).statusCode).toBe(500);
  expect((await app.inject({ url, headers })).json()).toMatchObject({ ...next, owners: [{ userId: "user-1" }] });
});

it("reward policy: non-admin cannot read or edit the audience", async () => {
  const member = { ...headers, "x-user-role": "viewer" };
  expect((await app.inject({ url, headers: member })).statusCode).toBe(403);
  expect((await app.inject({ url, headers: member, method: "PATCH", payload: selected })).statusCode).toBe(403);
});

it("portfolio audience: empty → selected → all → paused → off applies to future owners and stale previews", async () => {
  let version = 0;
  const save = async (mode: "off" | "selected" | "all", ownerIds: string[] = [], paused = false) => {
    const res = await app.inject({ url, headers, method: "PATCH", payload: { mode, ownerIds, paused, version } });
    expect(res.statusCode, res.body).toBe(200);
    version++;
  };
  const payload = { ...transactionPayload(), pointsFunding: { evidence: "USER_INSTRUCTION", currency: "TWD", cashAmount: 0 } };
  const post = (data: object, preview = false) => app.inject({ method: "POST", headers: { ...headers, "idempotency-key": "pilot" },
    url: "/portfolio/transactions" + (preview ? "/preview" : ""), payload: data });
  await save("selected");
  expect((await post(payload)).statusCode).toBe(403);
  await save("selected", ["user-1"]);
  const review = await post(payload, true);
  expect(review.statusCode).toBe(200);
  const { userId } = await app.persistence.resolveOrCreateUser("google", "owner-b", { email: "b@example.test", name: "B" });
  const other = async () => (await app.inject({ url: "/portfolio/reward-funding", headers: { "x-user-id": userId } })).json();
  expect(await other()).toEqual({ canFund: false, canCorrect: false });
  await save("all");
  expect(await other()).toEqual({ canFund: true, canCorrect: true });
  const future = await app.persistence.resolveOrCreateUser("google", "owner-c", { email: "c@example.test", name: "C" });
  expect((await app.inject({ url: "/portfolio/reward-funding", headers: { "x-user-id": future.userId } })).json()).toEqual(await other());
  await save("all", [], true);
  expect(await access()).toEqual({ canFund: false, canCorrect: true });
  const { previewId, confirmationDigest, capitalReductionDependencyDigest } = review.json();
  const approved = { ...payload, capitalReductionPreviewId: previewId, capitalReductionConfirmationDigest: confirmationDigest, capitalReductionDependencyDigest };
  expect((await post(approved)).json()).toMatchObject({ error: "points_paused" });
  await save("off");
  expect((await post(approved)).json()).toMatchObject({ error: "points_disabled" });
  expect((await app.persistence.loadStore("user-1")).accounting.facts.tradeEvents).toHaveLength(0);
  vi.spyOn(app.persistence, "getRewardFundingPolicy").mockRejectedValue(new Error("offline"));
  expect((await post(approved)).statusCode).toBe(503);
  expect((await post(transactionPayload())).statusCode).toBe(200);
});
