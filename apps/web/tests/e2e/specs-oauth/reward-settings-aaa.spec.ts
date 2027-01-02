import { TestEnv } from "@vakwen/config/test";
import { test } from "@vakwen/test-e2e/fixtures/oauthPages";
import { makeDeterministicIdToken } from "@vakwen/test-e2e/utils";
import { configureFunding } from "../rewardPurchase";

test("[reward settings]: select A → exclude B, pause, expand to all and revoke", async ({
  page, request, appShell,
}) => {
  await configureFunding(page, "off");
  const session = new URL("/__e2e/oauth-session", TestEnv.apiBaseUrl).href;
  const access = new URL("/portfolio/reward-funding", TestEnv.apiBaseUrl).href;
  const email = "pilot-a@example.test";
  const other = await request.post(session, {
    data: { id_token: makeDeterministicIdToken({ sub: "pilot-a", email, name: "Pilot owner" }) },
  });
  await appShell.assert.mxAssertEqual(other.ok(), true, "Owner A signed in separately");
  const panel = page.getByTestId("admin-settings-panel-reward-funding");
  const save = async (a: boolean, b: boolean, correct = a) => {
    const changed = page.waitForResponse(res => res.url().endsWith("/admin/settings/reward-funding") && res.request().method() === "PATCH");
    await panel.getByTestId("save-reward-funding").click();
    await appShell.assert.mxAssertEqual((await changed).ok(), true, "Saved policy");
    await panel.getByText("Saved. Changes are effective now.").waitFor();
    const first = await (await request.get(access)).json();
    const second = await (await page.request.get(access)).json();
    await appShell.assert.mxAssertEqual(first.canFund, a, "Owner A funding");
    await appShell.assert.mxAssertEqual(first.canCorrect, correct, "Owner A corrections");
    await appShell.assert.mxAssertEqual(second.canFund, b, "Owner B funding");
  };
  await page.goto("/admin/settings?tab=reward-funding");
  await panel.getByLabel("Selected owners").check();
  await panel.getByRole("searchbox").fill(email);
  await panel.getByRole("button", { name: /Add.*pilot-a/ }).click();
  await save(true, false);
  await page.reload();
  await panel.getByRole("button", { name: /Remove.*pilot-a/ }).waitFor();
  await panel.getByRole("checkbox").check();
  await save(false, false, true);
  await panel.getByRole("checkbox").uncheck();
  await panel.getByRole("button", { name: /Remove.*pilot-a/ }).click();
  await save(false, false);
  await panel.getByLabel("All owners", { exact: true }).check();
  await save(true, true);
  await panel.getByLabel("Off", { exact: true }).check();
  await save(false, false);
});

test.afterEach(async ({ page }) => { await configureFunding(page, "off"); });
