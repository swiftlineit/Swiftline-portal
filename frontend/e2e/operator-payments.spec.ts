import { expect, test, type Page, type Route } from "playwright/test";

const slug = "northstar-cargo";
const account = "507f1f77bcf86cd799439021";
const root = `/api/v1/operators/${slug}`;
const qrImage = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/K3sAAAAASUVORK5CYII=";

function json(route: Route, value: unknown, status = 200) {
  const origin = route.request().headers().origin;
  return route.fulfill({ status, contentType: "application/json", headers: origin ? { "access-control-allow-origin": origin, "access-control-allow-credentials": "true", vary: "Origin" } : undefined, body: JSON.stringify(value) });
}

async function fixture(page: Page, role: "CLIENT" | "OPERATOR_ADMIN" | "OPERATIONS" | "FINANCE", lostFirstResponse = false, paymentsActive = true) {
  const calls: string[] = [];
  const reviews: Record<string, unknown>[] = [];
  const keys: string[] = [];
  const topUps: Record<string, unknown>[] = [];
  let available = 100000;
  let verified = false;
  let loseResponse = lostFirstResponse;
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    calls.push(`${request.method()} ${path}`);
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": request.headers().origin ?? "http://127.0.0.1:3012", "access-control-allow-credentials": "true", "access-control-allow-headers": request.headers()["access-control-request-headers"] ?? "authorization,content-type,idempotency-key", "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS" } });
    if (path.endsWith("/auth/refresh")) return json(route, { success: true, accessToken: "operator-payments-test-token" });
    if (path.endsWith("/auth/me")) return json(route, { success: true, user: { name: "Operator User", email: "operator@example.test", role: "client" } });
    if (path === `${root}/me`) return json(route, { success: true, operator: { id: "507f1f77bcf86cd799439011", slug, companyName: "Northstar Cargo", paymentsActive }, membership: { role, assignedBranches: ["507f1f77bcf86cd799439041"] }, access: { mode: "MEMBER", readOnly: false } });
    if (path === `${root}/notifications`) return json(route, { success: true, notifications: [], unreadCount: 0 });
    if (path === `${root}/payments/accounts`) return json(route, { success: true, accounts: [{ _id: account, accountId: "BA-TEST-1", company: { companyName: "Operator Parts" } }], pagination: { page: 1, totalPages: 1, total: 1 } });
    if (path === `${root}/payments/wallet/accounts/${account}`) return json(route, { success: true, wallet: { currency: "INR", totalMinor: available, heldMinor: 0, availableMinor: available, status: "ACTIVE", openingReviewRequired: false, spendingLocked: false, topUpsEnabled: true, spendingEnabled: true }, qrAccounts: [{ id: "507f1f77bcf86cd799439061", slot: "PRIMARY", payeeName: "Operator bank", upiId: "operator@bank", version: 1, image: { dataUrl: qrImage, fileName: "test.png", mimeType: "image/png", uploadedAt: "2026-12-26T00:00:00Z" } }], topUps, pagination: { page: 1, totalPages: 1, total: topUps.length } });
    if (path === `${root}/payments/wallet/accounts/${account}/top-ups` && request.method() === "POST") {
      const key = request.headers()["idempotency-key"] ?? "";
      keys.push(key);
      const body = request.postDataJSON() as Record<string, unknown>;
      if (!topUps.length) { available += Number(body.amountMinor); topUps.push({ _id: "507f1f77bcf86cd799439071", ...body, status: "SUBMITTED", rejectionReason: "", createdAt: "2026-12-26T00:00:00Z" }); }
      if (loseResponse) { loseResponse = false; return json(route, { success: false, message: "Refresh its status before retrying." }, 503); }
      return json(route, { success: true, topUp: topUps[0] }, 201);
    }
    if (path === `${root}/payments/accounts/${account}/ledger`) return json(route, { success: true, transactions: [], pagination: { page: 1, totalPages: 1, total: 0 } });
    if (path === `${root}/payments/verification`) return json(route, { success: true, payments: verified ? [] : [{ id: "507f1f77bcf86cd799439081", businessAccountName: "Operator Parts", amountMinor: 50000, utr: "SHIPMENT-UTR-001", status: "SUBMITTED", payeeSnapshot: { payeeName: "Operator bank", upiId: "operator@bank" } }], counts: { SUBMITTED: verified ? 0 : 1, APPROVED: verified ? 1 : 0, REJECTED: 0 } });
    if (path === `${root}/payments/verification/507f1f77bcf86cd799439081/review`) { reviews.push(request.postDataJSON()); verified = true; return json(route, { success: true }); }
    if (path.includes("/payments/wallet/verification")) return json(route, { success: true, topUps: [], counts: { SUBMITTED: 0, APPROVED: 0, REJECTED: 0 }, totalPages: 1 });
    if (path.endsWith("/payments/refunds")) return json(route, { success: true, payouts: [], counts: { PENDING_VERIFICATION: 0 }, totalPages: 1 });
    if (path.endsWith("/payments/wallet/recoveries")) return json(route, { success: true, recoveries: [], totalPages: 1 });
    return json(route, { success: false, message: `No operator payment fixture for ${path}` }, 404);
  });
  return { calls, reviews, keys, topUps };
}

test("client uses the operator QR and receives provisional wallet funds", async ({ page }) => {
  test.setTimeout(90000);
  const api = await fixture(page, "CLIENT");
  await page.goto(`/portal/${slug}/payments`);
  await expect(page.getByRole("heading", { name: "Payments", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Add wallet funds", exact: true }).click();
  await expect(page.getByAltText("Payment QR for Operator bank")).toBeVisible();
  await expect(page.locator("main").getByText("Business account", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "Business account", exact: true })).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Search business accounts" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Available wallet balance/ })).toContainText("1,000");
  await page.getByLabel("Amount paid (₹)").fill("250");
  await page.getByLabel("UTR / bank reference").fill("CLIENT-TOPUP-001");
  await page.getByRole("button", { name: "Submit top-up" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add wallet funds", exact: true })).toBeFocused();
  await expect(page.getByText("CLIENT-TOPUP-001", { exact: true })).toBeVisible();
  await expect(page.getByText("Available", { exact: true }).locator("..")).toContainText("1,250");
  expect(api.topUps[0]).toMatchObject({ amountMinor: 25000, qrVersion: 1 });
  expect(api.keys[0]).toBeTruthy();
  await expect(page.getByRole("link", { name: /Available wallet balance/ })).toContainText("1,250");
  for (const name of ["UTR / reference", "Date & time", "Status", "Amount", "Receipt"]) {
    await expect(page.getByRole("heading", { name: "Top-up history" }).locator("..").getByRole("columnheader", { name, exact: true })).toBeVisible();
  }
  expect(api.calls.some((call) => /\/api\/v1\/(wallet|payment-verification|client\/payments)/.test(call))).toBe(false);
  await expect(page.getByRole("heading", { name: "Payment verification" })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

for (const role of ["OPERATOR_ADMIN", "OPERATIONS"] as const) test(`${role} verifies only after checking bank receipt`, async ({ page }) => {
  const api = await fixture(page, role);
  await page.goto(`/portal/${slug}/payments`);
  await expect(page.getByLabel("Payment status")).toHaveValue("ALL");
  await expect(page.getByRole("combobox", { name: "Business account", exact: true })).toHaveValue("Operator Parts");
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "Confirm", exact: true })).toBeDisabled();
  await expect(dialog).toContainText("SHIPMENT-UTR-001");
  await dialog.getByRole("checkbox").check();
  await dialog.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(api.reviews).toEqual([{ decision: "APPROVE", rejectionReason: "", bankConfirmed: true }]);
  await expect(page.getByRole("button", { name: "Submit top-up" })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("payment layouts keep compact forms, validation borders and responsive tables", async ({ page }, testInfo) => {
  await fixture(page, "CLIENT");
  await page.goto(`/portal/${slug}/payments`);
  await page.getByRole("button", { name: "Add wallet funds", exact: true }).click();
  const amount = page.getByLabel("Amount paid (₹)");
  await expect(amount).toBeVisible();
  await amount.fill("250");
  await page.getByLabel("UTR / bank reference").fill("LAYOUT-TOPUP-001");
  await page.getByRole("button", { name: "Submit top-up" }).click();
  await expect(page.getByText("LAYOUT-TOPUP-001", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Add wallet funds", exact: true }).click();
  await amount.evaluate((element) => element.setAttribute("aria-invalid", "true"));
  await amount.focus();
  await expect(amount).toHaveCSS("border-color", "rgb(225, 29, 72)");
  await expect(amount).toHaveCSS("box-shadow", "none");
  await amount.evaluate((element) => element.removeAttribute("aria-invalid"));
  await amount.blur();
  const collection = page.getByRole("combobox", { name: "Collection account", exact: true });
  await expect(collection).toHaveCSS("background-repeat", "no-repeat");
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => document.documentElement.setAttribute("data-portal-theme", value), theme);
    await amount.evaluate((element) => element.setAttribute("aria-invalid", "true"));
    await amount.focus();
    await expect(amount).toHaveCSS("border-color", "rgb(225, 29, 72)");
    await expect(amount).toHaveCSS("box-shadow", "none");
    await amount.evaluate((element) => element.removeAttribute("aria-invalid"));
    await amount.blur();
    await page.evaluate(() => window.scrollTo(0, 0));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`payments-${theme}.png`), fullPage: true });
  }
  for (const width of testInfo.project.name === "desktop-chromium" ? [768, 1024, 1920, 2560] : [375, 393]) {
    await page.setViewportSize({ width, height: 1000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect(page.getByRole("link", { name: /Available wallet balance/ })).toBeVisible();
  }
});

test("staff account picker searches inside the header and preserves selection until chosen", async ({ page }, testInfo) => {
  await fixture(page, "OPERATOR_ADMIN");
  let remoteLoads = 0;
  const remoteId = "507f1f77bcf86cd799439022";
  const remote = { _id: remoteId, accountId: "BA-TEST-2", company: { companyName: "Remote Parts" } };
  await page.route(`**${root}/payments/accounts?**`, async (route) => {
    const url = new URL(route.request().url());
    const query = url.searchParams.get("search") ?? "";
    const currentPage = Number(url.searchParams.get("page") ?? 1);
    if (query === "slow") await new Promise((resolve) => setTimeout(resolve, 800));
    return json(route, { success: true, accounts: query === "missing" ? [] : query === "remote" || currentPage === 2 ? [remote] : [{ _id: account, accountId: "BA-TEST-1", company: { companyName: "Operator Parts" } }], pagination: { page: currentPage, totalPages: query ? 1 : 2, total: query ? 1 : 2 } });
  });
  await page.route(`**${root}/payments/wallet/accounts/${remoteId}?**`, (route) => { remoteLoads += 1; return json(route, { success: true, wallet: { totalMinor: 5000, heldMinor: 0, availableMinor: 5000 }, qrAccounts: [], topUps: [], pagination: { totalPages: 1 } }); });
  await page.route(`**${root}/payments/accounts/${remoteId}/ledger?**`, (route) => json(route, { success: true, transactions: [], pagination: { totalPages: 1 } }));
  await page.goto(`/portal/${slug}/payments`);
  const picker = page.getByRole("combobox", { name: "Business account", exact: true });
  await expect(picker).toHaveValue("Operator Parts");
  await expect(page.getByRole("textbox", { name: "Search business accounts" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Search", exact: true })).toHaveCount(0);
  if ((page.viewportSize()?.width ?? 0) >= 1280) {
    const box = await picker.boundingBox();
    const heading = await page.getByRole("heading", { name: "Payments", exact: true }).boundingBox();
    expect(box!.x).toBeGreaterThan(heading!.x + heading!.width);
  }
  await picker.click();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByRole("option", { name: "Remote Parts" })).toBeVisible();
  await picker.fill("missing");
  await expect(page.getByText("No accounts found.")).toBeVisible();
  await picker.press("Escape");
  await expect(picker).toHaveValue("Operator Parts");
  await picker.click();
  await picker.fill("slow");
  await page.waitForRequest((request) => request.url().includes("search=slow"));
  await picker.fill("remote");
  await expect(page.getByRole("option", { name: "Remote Parts" })).toBeVisible();
  expect(remoteLoads).toBe(0);
  await picker.press("Enter");
  await expect(picker).toHaveValue("Remote Parts");
  await expect(page.getByRole("listbox", { name: "Business accounts", exact: true })).toHaveCount(0);
  await expect(page.getByText("Available", { exact: true }).locator("..")).toContainText("50.00");
  await picker.click();
  await picker.press("Escape");
  await expect(picker).toHaveValue("Remote Parts");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("staff-payments.png"), fullPage: true });
});

test("finance can inspect payment queues with no review controls", async ({ page }) => {
  const api = await fixture(page, "FINANCE");
  await page.goto(`/portal/${slug}/payments`);
  await expect(page.getByText("SHIPMENT-UTR-001")).toBeVisible();
  await expect(page.getByRole("button", { name: "Verify", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Reject", exact: true })).toHaveCount(0);
  await page.getByLabel("Verification queue").selectOption("refunds");
  await expect(page.getByText("No payments in this queue.")).toBeVisible();
  expect(api.reviews).toHaveLength(0);
});

test("a lost top-up response keeps the same request key and avoids another credit", async ({ page }) => {
  const api = await fixture(page, "CLIENT", true);
  await page.goto(`/portal/${slug}/payments`);
  await page.getByRole("button", { name: "Add wallet funds", exact: true }).click();
  await page.getByLabel("Amount paid (₹)").fill("250");
  await page.getByLabel("UTR / bank reference").fill("CLIENT-RETRY-001");
  await page.getByRole("button", { name: "Submit top-up" }).click();
  await expect(page.locator("p[role=alert]")).toContainText("Refresh its status before retrying.");
  await page.getByRole("button", { name: "Submit top-up" }).click();
  await expect(page.getByText("CLIENT-RETRY-001", { exact: true })).toBeVisible();
  expect(api.keys).toHaveLength(2);
  expect(api.keys[0]).toBe(api.keys[1]);
  expect(api.topUps).toHaveLength(1);
  await expect(page.getByText("Available", { exact: true }).locator("..")).toContainText("1,250");
});

test("a retired credit bookmark opens Payments without credit API requests", async ({ page }) => {
  const api = await fixture(page, "CLIENT");
  await page.goto(`/portal/${slug}/credit`);
  await expect(page).toHaveURL(new RegExp(`/portal/${slug}/payments$`));
  await expect(page.getByRole("heading", { name: "Payments", exact: true })).toBeVisible();
  expect(api.calls.some((call) => call.includes(`${root}/credit/`))).toBe(false);
});

test("pre-launch operator workspaces show gated Payments with no credit interface", async ({ page }) => {
  const api = await fixture(page, "CLIENT", false, false);
  await page.goto(`/portal/${slug}/credit`);
  await expect(page).toHaveURL(new RegExp(`/portal/${slug}/payments$`));
  await expect(page.getByRole("heading", { name: "Payments", exact: true })).toBeVisible();
  await expect(page.getByText(/awaiting the operator wallet launch/i)).toBeVisible();
  await expect(page.getByText(/credit/i)).toHaveCount(0);
  expect(api.calls.some((call) => call.includes(`${root}/credit/`))).toBe(false);
  expect(api.calls.some((call) => call.includes(`${root}/payments/accounts`))).toBe(false);
});

test("wallet dialog closes with Escape and preserves an unsubmitted reference", async ({ page }) => {
  const api = await fixture(page, "CLIENT");
  await page.goto(`/portal/${slug}/payments`);
  const open = page.getByRole("button", { name: "Add wallet funds", exact: true });
  await open.click();
  await page.getByLabel("UTR / bank reference").fill("UNSUBMITTED-001");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(open).toBeFocused();
  await open.click();
  await expect(page.getByLabel("UTR / bank reference")).toHaveValue("UNSUBMITTED-001");
  expect(api.topUps).toHaveLength(0);
});

test("payments show a centered spinner until financial accounts load", async ({ page }) => {
  await fixture(page, "CLIENT");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route(`**/api/v1/operators/${slug}/payments/accounts?**`, async (route) => { await gate; return route.fallback(); });
  await page.goto(`/portal/${slug}/payments`);
  const loader = page.getByRole("status").filter({ hasText: "Loading payments" });
  await expect(loader).toBeVisible();
  await expect(loader.locator("svg")).toHaveClass(/animate-spin/);
  release();
  await expect(page.getByRole("button", { name: "Add wallet funds", exact: true })).toBeVisible();
  await expect(loader).toHaveCount(0);
});
