import { expect, test, type Page, type Route } from "playwright/test";

const accountId = "507f1f77bcf86cd799439011";
const accountB = "507f1f77bcf86cd799439015";
const branchId = "507f1f77bcf86cd799439012";
const pickupId = "507f1f77bcf86cd799439013";
const date = "2026-12-29T10:00:00.000Z";
const zero = { totalShipments: 0, readyForLabel: 0, labelsCreated: 0, validationFailed: 0, needsReview: 0, addressValidated: 0 };
const pickupTask = { id: "pickup-requested", label: "Pickup requests awaiting confirmation", detail: "Review the client's request and confirm the collection.", category: "Pickups", tone: "warning", count: 260, href: "/dashboard/action-queues/pickup-requested" };
const paymentTask = { id: "wallet-topups", label: "Wallet top-ups awaiting verification", detail: "Review submitted wallet funding references.", category: "Payments", tone: "warning", count: 3, href: "/dashboard/payments/qr-verification?queue=wallet" };

function json(route: Route, value: unknown, status = 200) {
  const origin = route.request().headers().origin;
  return route.fulfill({ status, contentType: "application/json", headers: origin ? { "access-control-allow-origin": origin, "access-control-allow-credentials": "true" } : {}, body: JSON.stringify(value) });
}

function clientAccount(id: string, name: string) {
  return { membership: { role: "account_owner", status: "active" }, account: { id, accountId: name, status: "active", statusLabel: "Active", kycStatus: "verified", kycStatusLabel: "Verified", company: { companyName: name }, contact: {}, rateCard: { title: "Standard", assigned: true } }, dashboardAccess: { state: "READY", blockers: [] }, bookingAccess: { state: "READY", code: null, message: null }, assignedBranches: [{ _id: branchId, name: "Delhi", code: "DEL", status: "ACTIVE" }], shipments: { summary: zero, branchSummaries: [{ ...zero, branchId }], recentShipments: [] } };
}

async function fixture(page: Page, role = "operations") {
  const state = { tasks: [pickupTask, paymentTask], unavailable: [] as string[], failure: false, calls: 0, confirmed: false, scopes: [] as string[] };
  const pickup = { _id: pickupId, id: pickupId, requestNumber: "SLP-OLDER-RECORD", status: "REQUESTED", businessAccountId: accountId, businessAccountName: "Test Cargo", branchId: { _id: branchId, name: "Delhi", code: "DEL" }, pickupAddress: { addressLine1: "11 Test Road", townOrCity: "Delhi", postcode: "110001", countryName: "India" }, pickupContact: { name: "Fixture Contact", phone: "9999999999" }, requestedWindow: { startAt: date, endAt: date, timezone: "Asia/Kolkata" }, dispatchAt: date, expectedDelhiArrival: { date, window: "MORNING", timezone: "Asia/Kolkata" }, totalBoxes: 2, totalWeightKg: 4, parcelCount: 2, shipmentCount: 0, createdAt: date, documents: [], shipments: [], attempts: [] };
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request(); const url = new URL(request.url()); const path = url.pathname;
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": request.headers().origin || "*", "access-control-allow-credentials": "true", "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS", "access-control-allow-headers": "authorization,content-type" } });
    if (path.endsWith("/auth/refresh")) return json(route, { success: true, accessToken: "dashboard-ui-fixture" });
    if (path.endsWith("/auth/me")) return json(route, { success: true, user: { name: "Dashboard User", email: "fixture@example.test", role, hasSeenWelcome: true, assignedBranches: [branchId] } });
    if (path.endsWith("/auth/client-workspaces")) return json(route, { success: true, swiftline: true, operators: [] });
    if (path === "/api/v1/client/dashboard") return json(route, { success: true, accounts: [clientAccount(accountId, "Company A"), clientAccount(accountB, "Company B")] });
    if (path === "/api/v1/client/overview") return json(route, { success: true, summary: { totalShipments: 0, inTransit: 0, outForDelivery: 0, deliveredToday: 0, delayed: 0, customsHold: 0, holds: 0, exceptions: 0, actionRequired: 0, openClaims: 0, openTickets: 0 }, needsAttention: [], holds: [], actions: [], exceptions: [], holdCountsByCategory: {} });
    if (path === "/api/v1/dashboard-actions") {
      state.calls++; state.scopes.push(url.search);
      if (state.failure) return json(route, { success: false, message: "Action service unavailable" }, 503);
      const tasks = role === "client" ? [{ ...pickupTask, label: url.searchParams.get("businessAccountId") === accountB ? "Company B pickup follow-up" : "Company A pickup follow-up", href: `/client/action-queues/pickup-followup${url.search}` }] : state.tasks;
      return json(route, { success: true, tasks, unavailable: state.unavailable, generatedAt: date });
    }
    if (path.startsWith("/api/v1/dashboard-actions/")) {
      if (state.failure) return json(route, { success: false, message: "This action queue is not available to your login." }, 404);
      const pageNumber = Number(url.searchParams.get("page") || 1);
      return json(route, { success: true, queue: pickupTask, records: [{ id: pickupId, reference: pageNumber === 1 ? "SLP-OLDER-RECORD" : "SLP-NEXT-PAGE", detail: "Test Cargo", status: "REQUESTED", href: `/dashboard/pickups?pickupId=${pickupId}#pickup-action`, actionLabel: "Open pickup", at: date }], pagination: { page: pageNumber, limit: 25, total: 260, totalPages: 11 } });
    }
    if (path === `/api/v1/pickups/${pickupId}/confirm`) { state.confirmed = true; pickup.status = "CONFIRMED"; state.tasks = []; return json(route, { success: true, pickup }); }
    if (path === `/api/v1/pickups/${pickupId}`) return json(route, { success: true, pickup });
    if (path === "/api/v1/pickups") return json(route, { success: true, pickups: [] }); // The linked record is deliberately absent from this capped list.
    if (path.includes("available-drivers")) return json(route, { success: true, drivers: [] });
    if (path === "/api/v1/shipments/summary") return json(route, { success: true, bookedToday: 0, bookedYesterday: 0, inTransit: 0, delivered: 0, onHold: 0, exceptions: 0 });
    if (path === "/api/v1/dpd-shipments") return json(route, { success: true, shipments: [] });
    if (path.includes("operations-manifests")) return json(route, { success: true, items: [], pagination: { total: 0 } });
    if (path.includes("payment-verification")) return json(route, { success: true, payments: [], counts: { SUBMITTED: 0, APPROVED: 0, REJECTED: 0 } });
    if (path.includes("refund-verification")) return json(route, { success: true, payouts: [], counts: { PENDING_VERIFICATION: 0, VERIFIED: 0, REJECTED: 0 } });
    if (path.includes("wallet/verification")) return json(route, { success: true, topUps: [], recoveries: [], counts: { SUBMITTED: 0, APPROVED: 0, REJECTED: 0 }, total: 0, totalPages: 1, page: 1, pagination: { total: 0, totalPages: 1, page: 1 } });
    if (path.includes("support-tickets")) return json(route, { success: true, tickets: [], pagination: { total: 0 } });
    return json(route, { success: true, notifications: [], unreadCount: 0, announcements: [], disruptions: [], updates: [], pauses: [], shares: [], workspaces: [], operators: [], branches: [], accounts: [], total: 0, items: [] });
  });
  return state;
}

test("task card wraps on mobile and filters categories", async ({ page }, info) => {
  await fixture(page);
  await page.goto("/dashboard");
  const card = page.locator("section").filter({ has: page.getByRole("heading", { name: "Tasks requiring action", exact: true }) });
  await expect(card.getByRole("link", { name: /Pickup requests awaiting confirmation/ })).toBeVisible();
  await expect(card.getByRole("link", { name: /Wallet top-ups/ })).toBeVisible();
  await expect(card.getByText("260", { exact: true })).toBeVisible();
  await card.getByRole("button", { name: "Filter action tasks", exact: true }).click();
  await expect(card.getByRole("menuitemradio", { name: /^All tasks/ })).toHaveAttribute("aria-checked", "true");
  await card.getByRole("menuitemradio", { name: /^Payments/ }).click();
  await expect(card.getByRole("link", { name: /Wallet top-ups/ })).toBeVisible();
  await expect(card.getByRole("link", { name: /Pickup requests/ })).toHaveCount(0);
  await card.getByRole("button", { name: "Filter action tasks", exact: true }).click();
  await card.getByRole("menuitemradio", { name: /^All tasks/ }).click();
  await expect(card.getByText(pickupTask.detail, { exact: true })).toHaveCount(0);
  const distribution = page.locator("section").filter({ has: page.getByRole("heading", { name: "Shipment distribution", exact: true }) });
  if (info.project.name === "desktop-chromium") {
    await expect.poll(async () => Math.abs((await card.boundingBox())!.height - (await distribution.boundingBox())!.height)).toBeLessThan(2);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await card.screenshot({ path: info.outputPath("action-card.png") });
});

test("focused queue paginates and opens an older pickup directly", async ({ page }, info) => {
  await fixture(page);
  await page.goto("/dashboard");
  await page.getByRole("link", { name: /Pickup requests awaiting confirmation/ }).click();
  await expect(page.getByText("260 pending records")).toBeVisible();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByText("SLP-NEXT-PAGE", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Previous", exact: true }).click();
  await page.getByRole("link", { name: "Open pickup", exact: true }).click();
  await expect(page.getByRole("heading", { name: "SLP-OLDER-RECORD", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve pickup", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("linked-pickup.png"), fullPage: true });
});

test("resolved pickups leave the dashboard task queue", async ({ page }) => {
  const state = await fixture(page);
  await page.goto(`/dashboard/pickups?pickupId=${pickupId}`);
  await page.getByRole("button", { name: "Approve pickup", exact: true }).click();
  await expect.poll(() => state.confirmed).toBe(true);
  await page.goto("/dashboard");
  await expect(page.getByText("No tasks are waiting for action within your access.")).toBeVisible();
});

test("timed refresh updates the action card", async ({ page }) => {
  const state = await fixture(page);
  await page.clock.install();
  await page.goto("/dashboard");
  await expect(page.getByRole("link", { name: /Pickup requests awaiting confirmation/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Refresh action tasks" })).toHaveCount(0);
  const calls = state.calls;
  await page.clock.fastForward(61_000);
  await expect.poll(() => state.calls).toBeGreaterThan(calls);
});

test("failed sources never show a false all-clear", async ({ page }) => {
  const state = await fixture(page); state.tasks = []; state.unavailable = ["Pickup requests awaiting confirmation"];
  await page.goto("/dashboard");
  await expect(page.getByText(/Some queues could not be checked/)).toBeVisible();
  await expect(page.getByText("No tasks are waiting for action within your access.")).toHaveCount(0);
});

test("client account switching clears old task counts and scopes the new request", async ({ page }) => {
  const state = await fixture(page, "client");
  await page.goto("/client/dashboard");
  await expect(page.getByRole("link", { name: /Company A pickup follow-up/ })).toBeVisible();
  await page.locator("select").filter({ has: page.locator(`option[value='${accountB}']`) }).selectOption(accountB);
  await expect(page.getByRole("link", { name: /Company B pickup follow-up/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /Company A pickup follow-up/ })).toHaveCount(0);
  expect(state.scopes.at(-1)).toContain(`businessAccountId=${accountB}`);
  expect(state.scopes.at(-1)).toContain(`branchId=${branchId}`);
});

test("unavailable action queues show an actionable error", async ({ page }) => {
  const state = await fixture(page, "finance"); state.failure = true;
  await page.goto("/dashboard/action-queues/pickup-requested");
  await expect(page.getByRole("alert").filter({ hasText: "This action queue is not available to your login." })).toBeVisible();
});

test("payment tasks navigate to the matching verification section", async ({ page }) => {
  await fixture(page);
  await page.goto("/dashboard");
  const link = page.getByRole("link", { name: /Wallet top-ups awaiting verification/ });
  await expect(link).toHaveAttribute("href", "/dashboard/payments/qr-verification?queue=wallet");
  await link.click();
  await expect(page).toHaveURL(/queue=wallet/);
  await expect(page.getByRole("tab", { name: "Wallet top-ups", exact: true })).toHaveAttribute("aria-selected", "true");
});
