import { expect, test, type Page, type Route } from "playwright/test";

const slug = "northstar-cargo";
const shipmentId = "507f1f77bcf86cd799439051";
const awb = "NSCDEL241226001";

async function json(route: Route, body: unknown, status = 200) {
  const origin = route.request().headers().origin;
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body),
    headers: origin ? { "access-control-allow-origin": origin, "access-control-allow-credentials": "true", vary: "Origin" } : undefined });
}

async function workspace(page: Page, role: "OPERATOR_ADMIN" | "CLIENT" | "FINANCE" = "OPERATOR_ADMIN", failOnce = false) {
  const searches: URL[] = [];
  let failed = false;
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: {
      "access-control-allow-origin": request.headers().origin ?? "http://127.0.0.1:3001",
      "access-control-allow-credentials": "true",
      "access-control-allow-headers": request.headers()["access-control-request-headers"] ?? "authorization,content-type",
      "access-control-allow-methods": "GET,OPTIONS", vary: "Origin"
    } });
    if (path.endsWith("/auth/refresh")) return json(route, { success: true, accessToken: "operator-search-test" });
    if (path === `/api/v1/operators/${slug}/me`) return json(route, {
      success: true, operator: { id: "507f1f77bcf86cd799439011", slug, companyName: "Northstar Cargo" },
      membership: { role, assignedBranches: ["507f1f77bcf86cd799439031"] }, access: { mode: "MEMBER", readOnly: false }
    });
    if (path.endsWith("/profile") || path.endsWith("/auth/me")) return json(route, {
      success: true, user: { name: "Asha Mehta", email: "asha@example.test", role: "client", hasProfileImage: false }
    });
    if (path === `/api/v1/operators/${slug}/${role === "CLIENT" ? "booked-shipments" : "shipments"}`) {
      searches.push(url);
      if (failOnce && !failed) { failed = true; return json(route, { success: false, message: "Unavailable" }, 500); }
      const query = url.searchParams.get("search") ?? "";
      if (query === "slow") await new Promise((resolve) => setTimeout(resolve, 900));
      const match = query === "slow" || query === "recipient" || query.toUpperCase().startsWith("NSC");
      const label = query === "slow" ? "STALE-RESULT" : awb;
      const shipments = !match ? [] : role === "CLIENT"
        ? [{ id: shipmentId, swiftlineTrackingNumber: label, consignee: "Test recipient", status: "IN_TRANSIT" }]
        : [{ draft: { _id: shipmentId, bookingState: "BOOKED", consigneeEnteredAddress: { contactName: "Test recipient" } },
          shipment: { swiftlineTrackingNumber: label, parcelNumbers: [], status: "IN_TRANSIT" }, currentEvent: null }];
      return json(route, { success: true, shipments, pagination: { page: 1, total: shipments.length, totalPages: 1 } });
    }
    return json(route, { success: false, message: "Not part of this search fixture." }, 404);
  });
  await page.goto(`/portal/${slug}/tracking`);
  await expect(page.getByRole("combobox", { name: "Search pages and shipments" })).toBeEnabled();
  return searches;
}

for (const role of ["OPERATOR_ADMIN", "CLIENT"] as const) {
  test(`${role} searches permitted pages and uses its scoped shipment endpoint`, async ({ page }, testInfo) => {
    const searches = await workspace(page, role);
    const search = page.getByRole("combobox", { name: "Search pages and shipments" });
    await search.focus();
    const hint = page.getByText("Search pages or shipments.", { exact: true });
    await expect(hint).toBeVisible();
    await expect(page.getByRole("option")).toHaveCount(0);
    await expect(page.getByRole("listbox")).toHaveCount(0);
    expect((await hint.boundingBox())!.height).toBeLessThan(72);
    await search.fill("   ");
    await search.press("ArrowDown");
    await search.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/portal/${slug}/tracking$`));
    await expect(hint).toBeVisible();
    await expect(page.getByRole("option")).toHaveCount(0);
    expect(searches).toHaveLength(0);
    await search.fill("a");
    await expect(page.getByText("Type at least 2 characters to search booked shipments.")).toBeVisible();
    expect(searches).toHaveLength(0);
    await search.fill("tracking page");
    await expect(page.getByRole("option", { name: /Tracking/ })).toBeVisible();
    await search.press("ArrowDown");
    await search.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/portal/${slug}/tracking$`));
    await expect(search).toHaveAttribute("aria-expanded", "false");
    await search.fill("users");
    await expect(page.getByRole("option", { name: /Users/ })).toHaveCount(role === "CLIENT" ? 0 : 1);
    await search.fill("recipient");
    const result = page.getByRole("option", { name: new RegExp(awb) });
    await expect(result).toBeVisible();
    const request = searches.find((url) => url.searchParams.get("search") === "recipient");
    expect(request?.pathname).toBe(`/api/v1/operators/${slug}/${role === "CLIENT" ? "booked-shipments" : "shipments"}`);
    expect(request?.searchParams.get(role === "CLIENT" ? "limit" : "pageSize")).toBe("5");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`operator-search-${role.toLowerCase()}.png`), fullPage: true });
    await page.getByRole("switch", { name: "Dark mode" }).click();
    await search.focus();
    await expect(result).toBeVisible();
    await expect(search).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await page.screenshot({ path: testInfo.outputPath(`operator-search-${role.toLowerCase()}-dark.png`), fullPage: true });
    if (role === "CLIENT") await result.click();
    else { await search.press("ArrowDown"); await search.press("Enter"); }
    await expect(page).toHaveURL(new RegExp(`/portal/${slug}/shipments/${shipmentId}$`));
    await expect(search).toHaveValue("");
    await expect(search).toHaveAttribute("aria-expanded", "false");
  });
}

test("search handles empty results, errors, retry, clear and Escape", async ({ page }) => {
  await workspace(page, "FINANCE", true);
  const search = page.getByRole("combobox", { name: "Search pages and shipments" });
  await search.fill("create shipment");
  await expect(page.getByRole("option", { name: /Create shipment/ })).toHaveCount(0);
  await expect(page.getByText("Could not search shipments. Page navigation is still available.")).toBeVisible();
  await page.getByRole("button", { name: "Retry shipment search" }).click();
  await expect(page.getByText("No matching pages or shipments.")).toBeVisible();
  await search.fill(awb);
  await expect(page.getByRole("option", { name: new RegExp(awb) })).toBeVisible();
  await page.getByRole("button", { name: "Clear workspace search" }).click();
  await expect(search).toHaveValue("");
  await expect(page.getByText("Search pages or shipments.", { exact: true })).toBeVisible();
  await expect(page.getByRole("option")).toHaveCount(0);
  await expect(page.getByRole("option", { name: new RegExp(awb) })).toHaveCount(0);
  await search.press("Escape");
  await expect(search).toBeFocused();
  await expect(search).toHaveAttribute("aria-expanded", "false");
});

test("search ignores delayed results for an older query and dismisses outside", async ({ page }) => {
  const searches = await workspace(page);
  const search = page.getByRole("combobox", { name: "Search pages and shipments" });
  await search.fill("slow");
  await expect.poll(() => searches.some((url) => url.searchParams.get("search") === "slow")).toBe(true);
  await search.fill(awb);
  await expect(page.getByRole("option", { name: new RegExp(awb) })).toBeVisible();
  await expect(page.getByRole("option", { name: /STALE-RESULT/ })).toHaveCount(0);
  await page.mouse.click(page.viewportSize()!.width - 12, page.viewportSize()!.height - 12);
  await expect(search).toHaveAttribute("aria-expanded", "false");
  await search.focus();
  await expect(page.getByRole("option", { name: /STALE-RESULT/ })).toHaveCount(0);
});
