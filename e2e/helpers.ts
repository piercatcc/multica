import { expect, type Page } from "@playwright/test";
import { TestApiClient } from "./fixtures";


async function waitForIssuesPage(page: Page) {
  // The Issues panel's create button is icon-only; its label is the name.
  await expect(page.getByRole("button", { name: /New issue|新建任务/i }).first()).toBeVisible({
    timeout: 15000,
  });
}

export async function waitForPageText(page: Page, text: string, timeout = 30000) {
  await page.waitForFunction(
    (expected) => document.body?.innerText.includes(expected),
    text,
    { timeout },
  );
}

export async function reloadAppPage(page: Page) {
  await page.reload({ waitUntil: "domcontentloaded" });
  await waitForIssuesPage(page);
}

/** Both browser and API helpers use the local account. */
export async function loginAsDefault(page: Page): Promise<string> {
  const api = new TestApiClient();
  await api.login();
  const workspace = await api.ensureWorkspace();
  await page.addInitScript(() => localStorage.setItem("multica:chat:isOpen", "false"));
  await page.goto(`/${workspace.slug}/issues`, { waitUntil: "domcontentloaded" });
  await waitForIssuesPage(page);
  return workspace.slug;
}

/**
 * Create a TestApiClient logged in as the default E2E user.
 * Call api.cleanup() in afterEach to remove test data created during the test.
 */
export async function createTestApi(): Promise<TestApiClient> {
  const api = new TestApiClient();
  await api.login();
  await api.ensureWorkspace();
  return api;
}

export async function preferManualCreateMode(page: Page) {
  await page.evaluate(() => {
    localStorage.setItem(
      "multica_create_mode",
      JSON.stringify({ state: { lastMode: "manual" }, version: 0 }),
    );
  });
  await reloadAppPage(page);
  await waitForIssuesPage(page);
}

/** The app rail: workspace tiles, spaces, and the account menu. */
export function appRail(page: Page) {
  return page.getByRole("navigation", { name: "App navigation" });
}

/** The workspace avatar at the top of the rail. */
export function currentWorkspaceTile(page: Page) {
  return appRail(page).locator('[data-slot="workspace-avatar"]');
}

export async function openAccountMenu(page: Page) {
  // In `next dev`, the Next.js dev indicator sits in the bottom-left corner
  // directly over the rail's Account button and intercepts pointer clicks.
  await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
  const accountButton = appRail(page).getByRole("button", { name: "Account" });
  await expect(accountButton).toBeVisible({ timeout: 15000 });
  await accountButton.click();
  await expect(page.getByRole("menu")).toBeVisible();
}
