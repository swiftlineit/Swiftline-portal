import { expect, test, type Page, type Route } from "playwright/test";

const slug = "northstar-cargo";
const draftId = "507f1f77bcf86cd799439051";

function json(route: Route, body: unknown, status = 200) {
  const origin = route.request().headers().origin;
  return route.fulfill({
    status,
    contentType: "application/json",
    headers: origin ? { "access-control-allow-origin": origin, "access-control-allow-credentials": "true", vary: "Origin" } : undefined,
    body: JSON.stringify(body)
  });
}

async function mockHome(page: Page, role: "OPERATOR_ADMIN" | "OPERATIONS" | "FINANCE" | "CLIENT", companyName = "Northstar Cargo") {
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === "OPTIONS") {
      const origin = request.headers().origin ?? "http://127.0.0.1:3001";
      return route.fulfill({ status: 204, headers: {
        "access-control-allow-origin": origin,
        "access-control-allow-credentials": "true",
        "access-control-allow-headers": request.headers()["access-control-request-headers"] ?? "authorization,content-type",
        "access-control-allow-methods": request.headers()["access-control-request-method"] ?? "GET,POST,OPTIONS",
        vary: "Origin"
      } });
    }
    if (path.endsWith("/auth/refresh")) return json(route, { success: true, accessToken: "operator-home-test-token" });
    if (path === "/api/v1/auth/me") return json(route, { success: true, user: { name: "Asha Mehta", email: "asha@example.test", role: "client" } });
    if (path === "/api/v1/profile" || path === `/api/v1/operators/${slug}/profile`) return json(route, {
      success: true, user: { name: "Asha Mehta", email: "asha@example.test", role: "client", hasProfileImage: false }
    });
    if (path === `/api/v1/operators/${slug}/me`) return json(route, {
      success: true,
      operator: { id: "507f1f77bcf86cd799439011", slug, companyName },
      membership: { role, assignedBranches: [] },
      access: { mode: "MEMBER", readOnly: false }
    });
    if (path === `/api/v1/operators/${slug}/home`) return json(route, {
      success: true,
      role,
      shipmentCount: role === "CLIENT" ? 3 : 8,
      bookedToday: role === "CLIENT" ? 1 : 2,
      bookedThisMonth: role === "CLIENT" ? 3 : 8,
      inTransit: 2,
      banners: [],
      trend: Array.from({ length: 14 }, (_, index) => ({ day: `2026-10-${String(index + 18).padStart(2, "0")}`, count: index % 3, ...(role === "CLIENT" ? {} : { amountMinor: index % 3 * 10000 }) })),
      recentShipments: [{ id: draftId, awb: "NSCDEL311026001", accountName: "Northstar Parts", consignee: "Asha Shah", destinationCountry: "United Kingdom", status: "IN_TRANSIT", parcelCount: 2, bookingAmountMinor: 120000, currency: "INR", bookedAt: "2026-10-31T09:00:00.000Z" }],
      ...(role === "CLIENT" ? { credit: { availableCapacityMinor: 80000, totalOwedMinor: 20000, usedCreditMinor: 20000, creditLimitMinor: 100000 } } : {
        accountStatuses: [{ status: "active", count: 4 }, { status: "pending_review", count: 2 }],
        operations: { pendingAccountReviews: 2, pendingChanges: 1, pendingAmendments: 1, pendingCancellations: 0, queriesThisWeek: 3,
          pendingAccounts: [{ id: "507f1f77bcf86cd799439021", name: "Northstar Parts", createdAt: "2026-10-31T09:00:00.000Z" }],
          latestQueries: [] }
      })
    });
    return json(route, { success: false, message: `No home fixture for ${request.method()} ${path}` }, 404);
  });
}

for (const role of ["OPERATOR_ADMIN", "CLIENT"] as const) {
  test(`${role} separates workspace branding from signed-in email`, async ({ page }, testInfo) => {
    await mockHome(page, role, "asha@example.test");
    await page.goto(`/portal/${slug}`);
    const header = page.locator(".operator-topbar");
    const account = page.getByLabel("Account profile and options", { exact: true });
    await expect(page.getByRole("combobox", { name: "Search pages and shipments" })).toBeVisible();
    await expect(header.getByText("Company workspace", { exact: true })).toHaveCount(0);
    await expect(account).toContainText("asha@example.test");
    await expect(account).not.toContainText("Asha Mehta");
    const mobile = testInfo.project.name.startsWith("mobile");
    if (mobile) await page.getByRole("button", { name: "Open menu", exact: true }).click();
    const sidebar = page.locator("#operator-workspace-sidebar");
    await expect(sidebar.getByText("Operator portal", { exact: true })).toBeVisible();
    await expect(sidebar).not.toContainText("asha@example.test");
    await expect(sidebar).not.toContainText("Asha Mehta");
    if (mobile) await page.getByRole("button", { name: "Close menu", exact: true }).click();
    await account.click();
    await expect(header.getByText("Asha Mehta", { exact: true })).toBeVisible();
    await expect(header.getByText("asha@example.test", { exact: true }).filter({ visible: true }).last()).toBeVisible();
    await page.keyboard.press("Escape");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`operator-${role.toLowerCase()}-identity.png`), fullPage: true });
  });

  test(`${role} sees a responsive, role-specific workspace home`, async ({ page }, testInfo) => {
    await mockHome(page, role);
    await page.goto(`/portal/${slug}`, { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: role === "CLIENT" ? "My workspace" : "Workspace overview" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Booking activity" })).toBeVisible();
    await expect(page.getByRole("link", { name: "NSCDEL311026001" }).filter({ visible: true })).toBeVisible();
    if (role === "CLIENT") {
      await expect(page.getByRole("heading", { name: "Wallet available", exact: true })).toBeVisible();
      const overview = page.getByRole("region", { name: "Workspace overview", exact: true });
      await expect(overview.getByRole("heading", { name: "Payments", exact: true })).toHaveCount(0);
      await expect(overview.getByRole("heading", { name: "In transit", exact: true }).locator("..").locator("p").first()).toHaveText("2");
      await expect(overview.getByRole("article")).toHaveCount(4);
      await expect(page.getByRole("heading", { name: "Business wallet", exact: true })).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Payments setup", exact: true })).toHaveCount(0);
      const chart = page.getByRole("region", { name: "Booking activity", exact: true });
      const chartBounds = await chart.boundingBox();
      const rowBounds = await chart.locator("..").boundingBox();
      expect(Math.abs(chartBounds!.width - rowBounds!.width)).toBeLessThanOrEqual(1);
      await expect(page.getByRole("heading", { name: "Needs attention" })).toHaveCount(0);
    } else {
      await expect(page.getByRole("heading", { name: "Business accounts" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Client queries" })).toBeVisible();
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`operator-${role.toLowerCase()}-light.png`), fullPage: true });
    await page.getByRole("switch", { name: "Dark mode" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-portal-theme", "dark");
    await page.screenshot({ path: testInfo.outputPath(`operator-${role.toLowerCase()}-dark.png`), fullPage: true });
  });
}

test("workspace navigation collapses groups and keeps icon links named", async ({ page }, testInfo) => {
  await mockHome(page, "OPERATOR_ADMIN");
  await page.goto(`/portal/${slug}`);
  await expect(page.getByRole("heading", { name: "Workspace overview" })).toBeVisible();
  const mobile = testInfo.project.name.startsWith("mobile");
  if (mobile) await page.getByRole("button", { name: "Open menu", exact: true }).click();
  const sidebar = page.locator("#operator-workspace-sidebar");
  const operations = sidebar.getByRole("button", { name: "Operations", exact: true });
  await operations.click();
  await expect(operations).toHaveAttribute("aria-expanded", "false");
  await expect(sidebar.getByRole("link", { name: "Dashboard", exact: true })).toBeHidden();
  await operations.click();
  await expect(sidebar.getByRole("link", { name: "Dashboard", exact: true })).toHaveAttribute("aria-current", "page");
  if (!mobile) {
    await sidebar.getByRole("button", { name: "Collapse sidebar" }).click();
    await expect(sidebar.getByRole("link", { name: "Dashboard", exact: true })).toBeVisible();
    await expect(sidebar.getByRole("link", { name: "Create shipment", exact: true })).toBeVisible();
  }
});

test("mobile navigation traps focus, closes on Escape and restores page scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockHome(page, "OPERATOR_ADMIN");
  await page.goto(`/portal/${slug}`);
  await expect(page.getByRole("heading", { name: "Workspace overview" })).toBeVisible();
  const opener = page.getByRole("button", { name: "Open menu", exact: true });
  await opener.click();
  const drawer = page.getByRole("dialog", { name: "Operator workspace sidebar" });
  await expect(drawer).toBeVisible();
  expect(await page.locator("body").evaluate((node) => node.style.overflow)).toBe("hidden");
  await expect(page.locator(".operator-workspace-main")).toHaveAttribute("inert", "");
  const home = drawer.getByRole("link", { name: "Workspace home", exact: true });
  await expect(home).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(drawer.getByRole("link", { name: "Create shipment", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(home).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(opener).toBeFocused();
  expect(await page.locator("body").evaluate((node) => node.style.overflow)).toBe("");
  await opener.click();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(page.locator(".operator-workspace-main")).not.toHaveAttribute("inert", "");
  await expect(page.locator("#operator-workspace-sidebar")).not.toHaveAttribute("aria-modal", "true");
});

for (const role of ["OPERATIONS", "FINANCE", "CLIENT"] as const) {
  test(`${role} sees only its workspace navigation actions`, async ({ page }, testInfo) => {
    await mockHome(page, role);
    await page.goto(`/portal/${slug}`);
    await expect(page.getByRole("heading", { name: role === "CLIENT" ? "My workspace" : role === "FINANCE" ? "Finance overview" : "Workspace overview" })).toBeVisible();
    if (testInfo.project.name.startsWith("mobile")) await page.getByRole("button", { name: "Open menu", exact: true }).click();
    const sidebar = page.locator("#operator-workspace-sidebar");
    await expect(sidebar.getByRole("link", { name: "Users", exact: true })).toHaveCount(0);
    await expect(sidebar.getByRole("link", { name: "Individual rates", exact: true })).toHaveCount(0);
    await expect(sidebar.getByRole("link", { name: "Credit", exact: true }).first()).toBeVisible();
    await expect(sidebar.getByRole("link", { name: "Create shipment", exact: true })).toHaveCount(role === "FINANCE" ? 0 : 1);
    await expect(sidebar.getByRole("link", { name: "Client queries", exact: true })).toHaveCount(role === "OPERATIONS" ? 1 : 0);
  });
}

test("workspace layout fits tablet, laptop and wide desktop in both themes", async ({ page }, testInfo) => {
  await mockHome(page, "OPERATOR_ADMIN");
  await page.goto(`/portal/${slug}`);
  await expect(page.getByRole("heading", { name: "Workspace overview" })).toBeVisible();
  for (const theme of ["light", "dark"]) {
    if (theme === "dark") await page.getByRole("switch", { name: "Dark mode" }).click();
    for (const width of [375, 768, 1024, 1280, 1920, 2560]) {
      await page.setViewportSize({ width, height: 1000 });
      const layout = await page.evaluate(() => ({
        documentWidth: document.documentElement.scrollWidth,
        viewport: window.innerWidth,
        overflow: [...document.querySelectorAll("body *")].filter((node) => node.getBoundingClientRect().right > window.innerWidth + 1).slice(0, 12).map((node) => ({ tag: node.tagName, classes: node.className, right: node.getBoundingClientRect().right }))
      }));
      expect(layout.documentWidth, JSON.stringify({ theme, width, ...layout })).toBeLessThanOrEqual(layout.viewport);
      const content = page.locator("[data-operator-workspace-scroll]");
      expect(await content.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
      if (width >= 1024) await expect(page.locator("#operator-workspace-sidebar")).toHaveCSS("width", "240px");
      const bounds = await content.boundingBox();
      const frame = await content.locator("main").first().boundingBox();
      const header = await page.locator("[data-operator-header-content]").boundingBox();
      expect(Math.abs(frame!.width - bounds!.width)).toBeLessThanOrEqual(1);
      expect(Math.abs(frame!.x - bounds!.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(header!.width - bounds!.width)).toBeLessThanOrEqual(1);
      if (width === 1024) {
        const heading = await page.getByRole("heading", { name: "Workspace overview", exact: true }).boundingBox();
        expect(heading?.width).toBeGreaterThan(300);
      }
      await page.screenshot({ path: testInfo.outputPath(`operator-${theme}-${width}.png`), fullPage: true });
    }
  }
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-portal-theme", "dark");
});
