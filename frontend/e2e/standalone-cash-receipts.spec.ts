import { expect, test, type Page } from "playwright/test";

const branchId = "507f1f77bcf86cd799439011";
const legacyReceipt = {
  id: "507f1f77bcf86cd799439012", receiptNumber: "CR-LEGACY-001", receiptType: "STANDALONE",
  status: "FINALIZED", businessAccountId: null, branchId, shipmentDraftId: null,
  totalReceivedMinor: 10000, customerName: "Legacy Customer", gstin: "", address: "", mobileNumber: "",
  receiptDate: "2026-12-16T06:30:00.000Z", accountId: "", destination: "", customerReference: "",
  cashCustodyReference: "CASH-LEGACY", createdByName: "Receipt Staff", issuedAt: "2026-12-16T06:30:00.000Z"
};

async function mockReceipts(page: Page) {
  const requests: Array<Record<string, unknown>> = [];
  const errors: string[] = [];
  const receipts: Array<Record<string, unknown>> = [legacyReceipt];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    return ["localhost", "127.0.0.1"].includes(url.hostname) && url.port !== "5000"
      ? route.continue()
      : route.abort("blockedbyclient");
  });
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const json = (body: unknown) => route.fulfill({ json: body });
    if (path.endsWith("/auth/refresh")) return json({ success: true, accessToken: "receipt-browser-test" });
    if (path.endsWith("/auth/me")) return json({ success: true, user: {
      id: "507f1f77bcf86cd799439013", name: "Receipt Staff", email: "receipt@example.test", role: "operations", assignedBranches: [branchId]
    } });
    if (path.endsWith("/branches")) return json({ success: true, branches: [{ _id: branchId, name: "Delhi", code: "DEL", status: "ACTIVE" }] });
    if (path.endsWith("/business-accounts")) return json({ success: true, accounts: [] });
    if (path.endsWith("/cash-receipts")) {
      if (request.method() === "POST") {
        const body = request.postDataJSON() as Record<string, unknown>;
        requests.push(body);
        expect(request.headers()["idempotency-key"]).toBeTruthy();
        const receipt = {
          ...legacyReceipt, ...body, id: "507f1f77bcf86cd799439014", receiptNumber: "CR-NEW-001",
          totalReceivedMinor: body.amountMinor, cashCustodyReference: body.paymentReference,
          receiptDate: `${body.receiptDate}T06:30:00.000Z`
        };
        receipts.unshift(receipt);
        return json({ success: true, receipt });
      }
      return json({ success: true, receipts, pagination: { page: 1, limit: 5, total: receipts.length, totalPages: 1 } });
    }
    if (/\/cash-receipts\/[^/]+\/pdf$/.test(path)) return route.fulfill({ contentType: "application/pdf", body: "%PDF-1.4\n%%EOF" });
    return json({ success: true, notifications: [], unreadCount: 0, activities: [], members: [] });
  });
  return { requests, errors };
}

for (const [label, title, filenamePrefix] of [
  ["CASH_RECEIPT", "Cash Receipt", "CASH-RECEIPT"],
  ["RECEIVING_RECEIPT", "Receiving Receipt", "RECEIVING-RECEIPT"]
] as const) {
  test(`standalone ${title} saves its label and keeps it in history and downloads`, async ({ page }, info) => {
    const mock = await mockReceipts(page);
    await page.goto("/dashboard/cash-receipts");
    const selector = page.getByRole("combobox", { name: "Receipt label", exact: true });
    await expect(selector).toHaveValue("CASH_RECEIPT");
    await expect(selector.getByRole("option")).toHaveText(["Cash Receipt", "Receiving Receipt"]);
    const legacyRow = page.getByRole("row").filter({ hasText: "CR-LEGACY-001" });
    await expect(legacyRow.getByText("Cash Receipt", { exact: true })).toBeVisible();
    await selector.selectOption(label);
    await page.getByRole("textbox", { name: "Received from", exact: true }).fill("Walk-in Customer");
    await page.getByLabel("Receipt date", { exact: true }).fill("2026-12-16");
    await page.getByRole("spinbutton", { name: "Amount received (INR)", exact: true }).fill("123.45");
    await page.getByRole("textbox", { name: "Payment reference", exact: true }).fill("CASH-TEST-001");
    await page.getByRole("button", { name: `Generate ${title.toLowerCase()}`, exact: true }).click();
    await expect.poll(() => mock.requests.length).toBe(1);
    expect(mock.requests[0]).toMatchObject({ documentLabel: label, branchId, customerName: "Walk-in Customer", amountMinor: 12345 });
    const createdRow = page.getByRole("row").filter({ hasText: "CR-NEW-001" });
    await expect(createdRow.getByText(title, { exact: true })).toBeVisible();
    await page.reload();
    await expect(createdRow.getByText(title, { exact: true })).toBeVisible();
    const downloadPromise = page.waitForEvent("download");
    await createdRow.getByRole("button", { name: "Download", exact: true }).click();
    expect((await downloadPromise).suggestedFilename()).toBe(`${filenamePrefix}-CR-NEW-001.pdf`);
    expect(mock.errors).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await page.screenshot({ path: info.outputPath("standalone-receipt.png"), fullPage: true });
  });
}
