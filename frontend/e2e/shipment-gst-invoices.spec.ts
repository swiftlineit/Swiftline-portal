import { expect, test } from "playwright/test";

for (const audience of ["dashboard", "client"] as const) {
  for (const taxType of ["IGST", "CGST_SGST"] as const) {
    test(`excluded-rate invoice shows tax dashes for ${audience} ${taxType}`, async ({ page }, testInfo) => {
      test.setTimeout(90000);
      const browserErrors: string[] = [];
      page.on("pageerror", (error) => browserErrors.push(error.message));
      const draftId = "507f1f77bcf86cd799439051";
      await page.route("**/api/v1/**", (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        const origin = request.headers().origin ?? "http://127.0.0.1:3001";
        const headers = {
          "access-control-allow-origin": origin, "access-control-allow-credentials": "true",
          "access-control-allow-headers": "authorization,content-type", "access-control-allow-methods": "GET,POST,OPTIONS"
        };
        if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
        const json = (body: unknown) => route.fulfill({ headers, contentType: "application/json", body: JSON.stringify(body) });
        if (path.endsWith("/auth/refresh")) return json({ success: true, accessToken: "gst-invoice-test-token" });
        if (path.endsWith("/auth/me")) return json({ success: true, user: {
          _id: "507f1f77bcf86cd799439011", role: audience === "client" ? "client" : "admin",
          firstName: "GST", lastName: "Test", email: "gst@example.test"
        } });
        if (path.endsWith("/auth/client-workspaces")) return json({ success: true, swiftline: true, operators: [] });
        if (path.endsWith(`/drafts/${draftId}/invoice`) || path.endsWith(`/shipments/${draftId}/invoice`)) {
          return json({ success: true, invoice: {
            id: "gst-invoice", invoiceNumber: "SL/26-27/GST-TEST", financialYear: "26-27",
            shipmentDraftId: draftId, currency: "INR", supplier: { legalName: "Swiftline" },
            customer: { companyName: "GST Test Customer" }, shipment: { parcels: [] }, sacCode: "996812",
            description: "Excluded-rate shipment", taxableValueMinor: 118000,
            gstRatePercent: 0, taxTreatment: "NO_GST", taxType,
            cgstAmountMinor: 0, sgstAmountMinor: 0, igstAmountMinor: 0, totalTaxAmountMinor: 0,
            totalAmountMinor: 118000, advanceAppliedMinor: 118000, creditOutstandingMinor: 0,
            pricingSnapshot: { gstExcludedByRateCard: true, gstRate: 0, gstAmount: 0, totalAmount: 1180, lines: [] },
            reverseCharge: false, status: "ISSUED", validationWarnings: [], paymentStatus: "PAID",
            revision: 1, issuedAt: "2026-12-30T09:00:00Z", isLatest: true, versions: [{ revision: 1 }]
          } });
        }
        return json({ success: true, notifications: [], unreadCount: 0, accounts: [], announcements: [], shares: [] });
      });
      await page.goto(`/${audience}/shipments/${draftId}/invoice`);
      for (const label of taxType === "IGST" ? ["IGST"] : ["CGST", "SGST"]) {
        await expect(page.getByText(label, { exact: true }).locator("..")).toHaveText(`${label}-`, { timeout: 45000 });
      }
      await expect(page.getByText("Taxable Value", { exact: true }).locator("..")).toContainText("1,180.00");
      await expect(page.getByText("Total Chargeable", { exact: true }).locator("..")).toContainText("1,180.00");
      await expect(page.getByText(/(?:I|C|S)GST 18%/)).toHaveCount(0);
      expect(browserErrors).toEqual([]);
      await page.screenshot({ path: testInfo.outputPath("gst-excluded-invoice.png"), fullPage: true });
    });
  }
}
