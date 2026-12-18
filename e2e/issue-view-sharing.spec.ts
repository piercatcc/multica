import { test, expect } from "@playwright/test";
import { TestApiClient } from "./fixtures";

test.use({ locale: "en-US", colorScheme: "light", viewport: { width: 1280, height: 900 } });

test("a personal project view cannot be shared", async ({ page }, testInfo) => {
  const owner = new TestApiClient();
  const run = `${Date.now()}-${testInfo.workerIndex}`;
  const slug = `view-sharing-${run}`;
  const apiBase = process.env.NEXT_PUBLIC_API_URL || `http://localhost:${process.env.PORT || "8080"}`;
  await owner.login();
  const workspace = await owner.ensureWorkspace();
  expect(workspace.slug).toBe(slug);

  try {
    const project = await owner.createProject("Team project");
    const headers = (client: TestApiClient) => ({
      Authorization: `Bearer ${client.getToken()}`,
      "X-Workspace-ID": workspace.id,
    });
    const created = await page.request.post(`${apiBase}/api/issue-views`, {
      headers: headers(owner),
      data: {
        name: "Project review",
        scope_type: "project",
        scope_id: project.id,
        visibility: "private",
        definition_version: 1,
        query: {},
        display: {},
      },
    });
    expect(created.status()).toBe(201);
    const view = await created.json();
    const viewUrl = `${apiBase}/api/issue-views/${view.id}`;
    expect(view.visibility).toBe("private");

    await page.addInitScript((token) => {
      localStorage.setItem("multica:chat:isOpen", "false");
    }, owner.getToken());
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/${slug}/views`);
    const row = page.getByRole("row").filter({ hasText: "Project review" });
    const star = row.getByRole("button", { name: /Project review.*sidebar$/ });
    await expect(star).toBeVisible();
    if (await star.getAttribute("aria-pressed") !== "true") await star.click();
    await row.getByRole("button", { name: "Actions for Project review", exact: true }).click();
    await expect(page.getByRole("menuitem", { name: "Copy link", exact: true })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: /^Visible to/ })).toHaveCount(0);
    const rejected = await page.request.patch(viewUrl, {
      headers: headers(owner),
      data: { visibility: "workspace", expected_revision: view.revision },
    });
    expect(rejected.status()).toBe(400);
    await page.reload();
    await expect(row).toBeVisible();
  } finally {
    await owner.cleanup();
  }
});
