import { expect, test } from "@playwright/test";

test("enters the personal workspace without a login form or a stored browser token", async ({ page }) => {
  const authRequests: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/auth/") && request.method() === "POST") authRequests.push(path);
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page).toHaveURL(/\/[^/]+\/issues(?:[?#].*)?$/, { timeout: 30_000 });
  await expect(page.getByRole("button", { name: /new issue|新建任务/i }).first()).toBeVisible();
  expect(authRequests).toEqual(["/auth/local"]);
  expect(await page.evaluate(() => localStorage.getItem("multica_token"))).toBeNull();
});

test("ignores a previous workspace cookie at startup", async ({ page, baseURL }) => {
  const url = new URL("/", baseURL).href;
  await page.context().addCookies([
    { name: "multica_logged_in", value: "1", url },
    { name: "last_workspace_slug", value: "former-workspace", url },
  ]);
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("button", { name: /new issue|新建任务/i }).first()).toBeVisible({ timeout: 30_000 });
  expect(new URL(page.url()).pathname).not.toBe("/former-workspace/issues");
});

test("a rejected local session stops until the user requests a retry", async ({ page }) => {
  let calls = 0;
  await page.route("**/auth/local", async (route) => {
    const req = route.request();
    if (req.method() !== "POST") return route.continue();
    calls++;
    expect(req.headers()["x-multica-local"]).toBe("1");
    expect(req.headers().authorization).toBeUndefined();
    await route.fulfill({ status: 403, json: { error: "local only" } });
  });
  await page.goto("/login");
  const retry = page.getByRole("button", { name: /try again|重试/i });
  await expect(retry).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  expect(calls).toBe(1);
  await retry.click();
  await expect.poll(() => calls).toBe(2);
  await expect(retry).toBeVisible();
});
