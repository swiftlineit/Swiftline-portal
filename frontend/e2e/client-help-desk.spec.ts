import { expect as baseExpect, test, type Page } from "playwright/test";
import { ticketCategories, requiresRelatedShipment, type ClientSupportContacts, type SupportTicket, type TicketStatus, type TicketCategory } from "../src/lib/supportTickets";

test.setTimeout(120_000);
const expect = baseExpect.configure({ timeout: 30_000 });

const now = "2026-12-28T06:00:00.000Z";
const contacts: ClientSupportContacts = {
  accounts: [
    { id: "account-1", accountId: "BA-001", companyName: "Example Exporters", manager: { name: "Asha Sharma", email: "asha@example.test", phone: "+91 90000 00001" } },
    { id: "account-2", accountId: "BA-002", companyName: "Second Exporters", manager: { name: "Rahul Singh", email: "rahul@example.test", phone: "+91 90000 00002" } }
  ],
  escalationManager: { name: "Jaiveer Singh", email: "jaiveer@swiftlineindia.com" }
};

function ticket(status: TicketStatus = "OPEN"): SupportTicket {
  return {
    id: "ticket-1", ticketNumber: "TKT/26-27/00001", businessAccountId: "account-1", branchId: "branch-1",
    category: "OTHER", priority: "NORMAL", status, subject: "Help with a booking", relatedShipmentDraftId: null,
    assignedTo: null, lastMessageAt: now, resolvedAt: status === "RESOLVED" ? now : null,
    closedAt: status === "CLOSED" ? now : null, createdAt: now, updatedAt: now,
    // A stale backend allowance must never override a terminal ticket status.
    resolvedReplyAllowance: status === "RESOLVED" ? { used: 0, max: 2 } : null,
    account: { id: "account-1", accountId: "BA-001", companyName: "Example Exporters" },
    branch: { id: "branch-1", name: "Delhi", code: "DEL" }, creator: { id: "client-1", name: "Client User", email: "client@example.test" },
    assignee: null, relatedShipment: null,
    statusHistory: [{ fromStatus: null, toStatus: "OPEN", changedBy: "client-1", note: "Ticket raised by customer.", changedAt: now }], messages: [
      { id: "message-1", authorId: "client-1", authorType: "CLIENT", authorName: "Client User", message: "Please help with the booking details.", internal: false, createdAt: now }
    ]
  };
}

async function mockHelpDesk(page: Page, options: { status?: TicketStatus; missingManager?: boolean; failContacts?: boolean; resolvedWhileTyping?: boolean; role?: "client" | "operations"; conversation?: boolean } = {}) {
  let currentTicket = ticket(options.status);
  if (options.conversation) {
    currentTicket.messages.push(
      { id: "staff-message", authorId: "staff-1", authorType: "ADMIN", authorName: "Asha Sharma", message: "We have checked the booking and requested an update from the delivery team.", internal: false, createdAt: "2026-12-28T06:01:00.000Z" },
      { id: "client-follow-up", authorId: "client-1", authorType: "CLIENT", authorName: "Client User", message: `Thank you. Here is the shipment reference:\n${"SWIFTLINE1234567890".repeat(5)}`, internal: false, createdAt: "2026-12-28T06:02:00.000Z" },
    );
    if (options.role === "operations") currentTicket.messages.push({ id: "internal-message", authorId: "staff-1", authorType: "ADMIN", authorName: "Asha Sharma", message: "Follow up with the delivery team before the next update.", internal: true, createdAt: "2026-12-28T06:03:00.000Z" });
    currentTicket.statusHistory.push({ fromStatus: "OPEN", toStatus: "IN_PROGRESS", changedBy: "staff-1", note: "Delivery update requested.", changedAt: "2026-12-28T06:01:30.000Z" });
  }
  let contactsUnavailable = Boolean(options.failContacts);
  const replies: string[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const headers = {
      "access-control-allow-origin": request.headers().origin || "*",
      "access-control-allow-credentials": "true",
      "access-control-allow-headers": request.headers()["access-control-request-headers"] || "authorization,content-type",
      "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS"
    };
    const respond = (options: Parameters<typeof route.fulfill>[0]) => route.fulfill({ ...options, headers });
    if (request.method() === "OPTIONS") return respond({ status: 204 });
    if (path.endsWith("/auth/refresh")) return respond({ json: { success: true, accessToken: "test-token" } });
    if (path.endsWith("/auth/me")) return respond({ json: { success: true, user: { id: "client-1", name: "Client User", email: "client@example.test", role: options.role || "client" } } });
    if (path.endsWith("/auth/client-workspaces")) return respond({ json: { success: true, swiftline: true, operators: [] } });
    if (path.endsWith("/client/dashboard")) return respond({ json: { success: true, accounts: [] } });
    if (path.endsWith("/client/rate-card-shares")) return respond({ json: { success: true, shares: [], unreadCount: 0 } });
    if (path.endsWith("/notifications")) return respond({ json: { success: true, notifications: [], unreadCount: 0 } });
    if (path.endsWith("/service-disruptions")) return respond({ json: { success: true, disruptions: [] } });
    if (path.endsWith("/regulatory-updates")) return respond({ json: { success: true, updates: [] } });
    if (path.endsWith("/support-tickets/context")) {
      if (!path.includes("/client/")) return respond({ json: { success: true, admins: [] } });
      if (contactsUnavailable) return respond({ status: 500, json: { success: false, message: "Unavailable" } });
      return respond({ json: { success: true, ...contacts, ...(options.missingManager ? { accounts: [{ ...contacts.accounts[0], manager: null }] } : {}) } });
    }
    if (path.endsWith("/support-ticket-drafts")) return respond({ json: { success: true, drafts: [] } });
    if (path.endsWith("/support-tickets")) return respond({ json: { success: true, tickets: [currentTicket], pagination: { page: 1, limit: 20, total: 1, totalPages: 1 } } });
    if (path.endsWith("/ticket-1/replies")) {
      const { message } = request.postDataJSON();
      replies.push(message);
      if (options.resolvedWhileTyping) {
        currentTicket = ticket("RESOLVED");
        return respond({ status: 409, json: { success: false, message: "This ticket is resolved or closed. Please raise a new ticket if you still need help." } });
      }
      currentTicket = { ...currentTicket, messages: [...currentTicket.messages, { id: "message-2", authorId: "client-1", authorType: "CLIENT", authorName: "Client User", message, internal: false, createdAt: now }] };
      return respond({ json: { success: true, ticket: currentTicket, message: "Reply sent." } });
    }
    if (path.endsWith("/support-tickets/ticket-1")) return respond({ json: { success: true, ticket: currentTicket } });
    return respond({ json: { success: true } });
  });
  return { replies, recoverContacts: () => { contactsUnavailable = false; }, setTicket: (next: SupportTicket) => { currentTicket = next; } };
}

const channelCategories: TicketCategory[] = ["BILLING_ISSUE", "PORTAL_ISSUE", "LOST_SHIPMENT", "DAMAGED_SHIPMENT", "MISSING_CONTENTS"];

for (const role of ["client", "operations"] as const) {
  test(`${role} ticket table links the shipment below the ticket number and keeps the correct columns`, async ({ page }, testInfo) => {
    const { setTicket } = await mockHelpDesk(page, { role });
    const root = role === "client" ? "/client" : "/dashboard";
    setTicket({
      ...ticket(), relatedShipmentDraftId: "shipment-1",
      sla: { firstResponseDueAt: now, firstRespondedAt: null, breached: true, open: true },
      relatedShipment: { draftId: "shipment-1", awb: "SLC123456789", origin: "Delhi", destination: "London", consignee: "Example Consignee", bookedAt: now, statusLabel: "In transit", lastScan: null, service: "Express" }
    });
    await page.goto(`${root}/tickets`, { waitUntil: "domcontentloaded" });
    const table = page.getByRole("table");
    await expect(table.getByRole("columnheader", { name: "Subject", exact: true })).toHaveCount(role === "client" ? 1 : 0);
    const ticketCell = table.getByRole("row").filter({ hasText: "TKT/26-27/00001" }).getByRole("cell").first();
    await expect(ticketCell).toContainText("TKT/26-27/00001");
    await expect(ticketCell.getByRole("link", { name: "AWB: SLC123456789", exact: true })).toHaveAttribute("href", `${root}/shipments/shipment-1`);
    await expect(table.getByText("Help with a booking", { exact: true })).toHaveCount(role === "client" ? 1 : 0);
    const slaIcon = table.getByRole("button", { name: "SLA exceeded", exact: true });
    await expect(slaIcon).toBeVisible();
    await expect(table.getByText("SLA exceeded", { exact: true })).toHaveCount(0);
    const statusBadge = table.getByText("Open", { exact: true });
    const badgeBox = await statusBadge.boundingBox();
    const iconBox = await slaIcon.boundingBox();
    expect(iconBox!.x).toBeGreaterThanOrEqual(badgeBox!.x + badgeBox!.width);
    expect(Math.abs(iconBox!.y + iconBox!.height / 2 - badgeBox!.y - badgeBox!.height / 2)).toBeLessThan(2);
    if (testInfo.project.name === "mobile-chromium") await slaIcon.click();
    else await slaIcon.hover();
    const slaTooltip = page.getByRole("tooltip");
    await expect(slaTooltip).toBeVisible();
    await expect(slaTooltip).toHaveText("SLA exceeded");
    const tooltipBox = await slaTooltip.boundingBox();
    const activeIconBox = await slaIcon.boundingBox();
    const viewport = page.viewportSize()!;
    expect(tooltipBox!.width).toBeLessThanOrEqual(128);
    expect(tooltipBox!.height).toBeLessThanOrEqual(40);
    const tooltipGap = tooltipBox!.y >= activeIconBox!.y + activeIconBox!.height
      ? tooltipBox!.y - activeIconBox!.y - activeIconBox!.height
      : activeIconBox!.y - tooltipBox!.y - tooltipBox!.height;
    expect(tooltipGap).toBeGreaterThanOrEqual(4);
    expect(tooltipGap).toBeLessThanOrEqual(10);
    expect(tooltipBox!.x).toBeGreaterThanOrEqual(0);
    expect(tooltipBox!.x + tooltipBox!.width).toBeLessThanOrEqual(viewport.width);
    expect(tooltipBox!.y + tooltipBox!.height).toBeLessThanOrEqual(viewport.height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("ticket-table-shipment.png"), fullPage: true });
    if (testInfo.project.name !== "mobile-chromium") {
      await page.mouse.move(0, 0);
      await expect(slaTooltip).toBeHidden();
      await slaIcon.focus();
      await expect(slaTooltip).toBeVisible();
    }
    await page.keyboard.press("Escape");
    await expect(slaTooltip).toBeHidden();

    setTicket({
      ...ticket(role === "operations" ? "RESOLVED" : "IN_PROGRESS"),
      sla: { firstResponseDueAt: "2026-12-28T05:00:00.000Z", firstRespondedAt: now, breached: true, open: false }
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(table.getByText(role === "operations" ? "Resolved" : "Under Investigation", { exact: true })).toBeVisible();
    await expect(table.getByRole("button", { name: "SLA exceeded", exact: true })).toHaveCount(0);
    await expect(table.getByText(/Reply due/)).toHaveCount(0);

    setTicket(ticket());
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(table.getByRole("cell").filter({ hasText: "TKT/26-27/00001" })).toBeVisible();
    await expect(table.locator('a[href*="/shipments/"]')).toHaveCount(0);
    await expect(table.getByRole("button", { name: "SLA exceeded", exact: true })).toHaveCount(0);
  });
}

for (const { value: category } of ticketCategories) {
  test(`client ticket details show their dedicated manager and director contact for ${category}`, async ({ page }, testInfo) => {
    const { setTicket } = await mockHelpDesk(page);
    const linked = requiresRelatedShipment(category);
    const supported = channelCategories.includes(category);
    setTicket({ ...ticket(), category, relatedShipmentDraftId: linked ? "shipment-1" : null });
    await page.goto("/client/tickets/ticket-1", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "Help with a booking", exact: true })).toBeVisible();
    const accounts = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Accounts & billing", exact: true }) });
    const claims = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Claims & general enquiries", exact: true }) });
    const director = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Managing Director / Director's Office", exact: true }) });
    const manager = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Dedicated account manager", exact: true }) });
    await expect(accounts).toHaveCount(supported ? 1 : 0);
    await expect(claims).toHaveCount(supported ? 1 : 0);
    await expect(director).toHaveCount(1);
    await expect(manager).toHaveCount(1);
    await expect(director.getByRole("link", { name: "director@swiftlineindia.com", exact: true })).toHaveAttribute("href", "mailto:director@swiftlineindia.com");
    await expect(manager.getByText("Asha Sharma", { exact: true })).toBeVisible();
    await expect(manager.getByRole("link", { name: "asha@example.test", exact: true })).toHaveAttribute("href", "mailto:asha@example.test");
    await expect(manager.getByRole("link", { name: "+91 90000 00001", exact: true })).toHaveAttribute("href", "tel:+919000000001");
    if (supported) {
      await expect(accounts.getByRole("link", { name: "Accounts@swiftlineindia.com", exact: true })).toHaveAttribute("href", "mailto:Accounts@swiftlineindia.com");
      await expect(claims.getByRole("link", { name: "info@swiftlinefreight.com", exact: true })).toHaveAttribute("href", "mailto:info@swiftlinefreight.com");
      await expect(director.filter({ has: page.getByRole("heading", { name: "Accounts & billing", exact: true }) })).toHaveCount(1);
      await expect(director.filter({ has: page.getByRole("heading", { name: "Claims & general enquiries", exact: true }) })).toHaveCount(1);
    } else {
      await expect(director.filter({ has: page.getByRole("heading", { name: "Accounts & billing", exact: true }) })).toHaveCount(0);
    }
    const managerHeading = await manager.getByRole("heading", { name: "Dedicated account manager", exact: true }).elementHandle();
    const directorHeading = await director.getByRole("heading", { name: "Managing Director / Director's Office", exact: true }).elementHandle();
    expect(await managerHeading!.evaluate((element, heading) => Boolean(element.compareDocumentPosition(heading!) & Node.DOCUMENT_POSITION_FOLLOWING), directorHeading)).toBe(true);
    if (linked) {
      const shipment = page.getByRole("link", { name: "Open shipment details", exact: true });
      expect(await shipment.evaluate((element, heading) => Boolean(element.compareDocumentPosition(heading!) & Node.DOCUMENT_POSITION_FOLLOWING), managerHeading)).toBe(true);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    if (category === "BILLING_ISSUE" || category === "LOST_SHIPMENT") {
      await manager.scrollIntoViewIfNeeded();
      await page.screenshot({ path: testInfo.outputPath(`ticket-${category.toLowerCase()}-contacts.png`), fullPage: true });
    }
  });
}

for (const account of [
  { id: "account-2", manager: contacts.accounts[1].manager! },
  { id: "unavailable-account", manager: { name: "Annu Yadav", email: "swiftlineannu@gmail.com", phone: "+91 70271 16600" } }
]) {
  test(`ticket details use the correct manager for ${account.id}`, async ({ page }) => {
    const { setTicket } = await mockHelpDesk(page);
    setTicket({ ...ticket(), businessAccountId: account.id });
    await page.goto("/client/tickets/ticket-1", { waitUntil: "domcontentloaded" });
    const manager = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Dedicated account manager", exact: true }) });
    await expect(manager.getByText(account.manager.name, { exact: true })).toBeVisible();
    await expect(manager.getByRole("link", { name: account.manager.email, exact: true })).toHaveAttribute("href", `mailto:${account.manager.email}`);
    await expect(manager.getByRole("link", { name: "asha@example.test", exact: true })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "director@swiftlineindia.com", exact: true })).toHaveAttribute("href", "mailto:director@swiftlineindia.com");
  });
}

test("staff ticket details do not show the client support channel cards", async ({ page }) => {
  const { setTicket } = await mockHelpDesk(page, { role: "operations" });
  for (const category of channelCategories) {
    setTicket({ ...ticket(), category });
    await page.goto("/dashboard/tickets/ticket-1", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "Manage Ticket", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Accounts & billing", exact: true })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Claims & general enquiries", exact: true })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Managing Director / Director's Office", exact: true })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Dedicated account manager", exact: true })).toHaveCount(0);
  }
});

test("shows account-specific managers, support channels and the ticket table without exports", async ({ page }, testInfo) => {
  await mockHelpDesk(page);
  await page.goto("/client/tickets", { waitUntil: "domcontentloaded" });
  const support = page.getByRole("region", { name: "Support contacts" });
  await expect(support.getByRole("heading", { name: "Dedicated account manager" })).toHaveCount(2);
  for (const account of contacts.accounts) {
    const card = support.getByRole("article").filter({ hasText: account.manager!.name });
    await expect(card.getByText(account.manager!.name)).toBeVisible();
    await expect(card.getByRole("link", { name: account.manager!.email })).toHaveAttribute("href", `mailto:${account.manager!.email}`);
    await expect(card.getByRole("link", { name: account.manager!.phone })).toBeVisible();
  }
  const escalation = support.getByRole("article").filter({ has: page.getByRole("heading", { name: "Escalation manager" }) });
  await expect(escalation.getByText("Jaiveer Singh")).toBeVisible();
  await expect(escalation.locator('a[href^="tel:"]')).toHaveCount(0);
  await expect(escalation.getByRole("link")).toHaveAttribute("href", "mailto:jaiveer@swiftlineindia.com");
  const generalSupport = support.getByRole("article").filter({ has: page.getByRole("heading", { name: "Call us & email us", exact: true }) });
  await expect(generalSupport.getByRole("link", { name: "+91 98177 17689" })).toHaveAttribute("href", "tel:+919817717689");
  await expect(generalSupport.getByRole("link", { name: "info@swiftlinefreight.com", exact: true })).toHaveAttribute("href", "mailto:info@swiftlinefreight.com");
  await expect(support.getByText("Monday to Saturday")).toHaveCount(0);
  await expect(support.getByText("10:00 AM to 7:00 PM (IST)")).toHaveCount(0);
  await expect(support.getByRole("heading", { name: "Accounts & billing", exact: true })).toHaveCount(0);
  await expect(support.getByRole("heading", { name: "Claims & general enquiries", exact: true })).toHaveCount(0);
  await expect(support.getByRole("link", { name: "info@swiftlinefreight.com", exact: true })).toHaveCount(1);
  await expect(support.getByText("Specialized support channels")).toHaveCount(0);
  await expect(support.locator("h2 svg, h3 svg, article > span > svg")).toHaveCount(0);
  await expect(support.locator('a[href^="mailto:"] svg')).toHaveCount(4);
  await expect(page.getByRole("table")).toContainText("Help with a booking");
  await expect(page.getByRole("button", { name: /export|download/i })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Under Investigation|Awaiting Customer|Awaiting Carrier/ })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("help-desk-contacts.png"), fullPage: true });
});

test("shows Annu Yadav for follow-ups when the staff creator is unavailable", async ({ page }, testInfo) => {
  await mockHelpDesk(page, { missingManager: true });
  await page.goto("/client/tickets", { waitUntil: "domcontentloaded" });
  const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Dedicated account manager" }) });
  await expect(page.getByText("Follow-up support", { exact: true })).toHaveCount(0);
  await expect(card.getByText("Annu Yadav", { exact: true })).toBeVisible();
  await expect(card.getByRole("link", { name: "+91 70271 16600" })).toHaveAttribute("href", "tel:+917027116600");
  await expect(card.getByRole("link", { name: "swiftlineannu@gmail.com" })).toHaveAttribute("href", "mailto:swiftlineannu@gmail.com");
  await expect(card.locator("h2 svg, article > span > svg")).toHaveCount(0);
  await expect(card.locator("p > svg, a > svg")).toHaveCount(3);
  await expect(page.getByRole("link", { name: "+91 98177 17689" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("help-desk-follow-up.png"), fullPage: true });
});

test("retries manager details without blocking the ticket table", async ({ page }) => {
  const { recoverContacts } = await mockHelpDesk(page, { failContacts: true });
  await page.goto("/client/tickets", { waitUntil: "domcontentloaded" });
  await expect(page.getByText("Your account manager details could not be loaded.")).toBeVisible();
  await expect(page.getByRole("table")).toBeVisible();
  recoverContacts();
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(page.getByText("Asha Sharma", { exact: true })).toBeVisible();
});

async function expectTimelineSides(page: Page) {
  const conversation = await page.locator("#ticket-conversation").boundingBox();
  const raised = await page.getByText("Ticket raised by customer.", { exact: true }).boundingBox();
  const updated = await page.getByText("Delivery update requested.", { exact: true }).boundingBox();
  expect(conversation).not.toBeNull();
  expect(raised).not.toBeNull();
  expect(updated).not.toBeNull();
  const middle = conversation!.x + conversation!.width / 2;
  expect(raised!.x + raised!.width / 2).toBeGreaterThan(middle);
  expect(updated!.x + updated!.width / 2).toBeLessThan(middle);
}

for (const status of ["RESOLVED", "CLOSED"] as const) {
  test(`clients can read ${status.toLowerCase()} conversations but cannot reply`, async ({ page }, testInfo) => {
    const { replies } = await mockHelpDesk(page, { status, conversation: true });
    await page.goto("/client/tickets/ticket-1", { waitUntil: "domcontentloaded" });
    await expect(page.getByText("Please help with the booking details.")).toBeVisible();
    await expect(page.getByText(/Replies are disabled/)).toBeVisible();
    await expect(page.getByRole("textbox")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Send", exact: true })).toHaveCount(0);
    expect(replies).toHaveLength(0);
    await expectTimelineSides(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    if (status === "RESOLVED") {
      if (testInfo.project.name === "desktop-chromium") await page.setViewportSize({ width: 1920, height: 1080 });
      await page.locator("#ticket-conversation").scrollIntoViewIfNeeded();
      await page.screenshot({ path: testInfo.outputPath("client-ticket-detail.png"), fullPage: true });
    }
  });

  test(`staff retain reply controls for ${status.toLowerCase()} tickets`, async ({ page }, testInfo) => {
    await mockHelpDesk(page, { status, role: "operations", conversation: true });
    await page.goto("/dashboard/tickets/ticket-1", { waitUntil: "domcontentloaded" });
    await expect(page.getByPlaceholder("Write a clear response")).toBeVisible();
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
    await expectTimelineSides(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    if (status === "RESOLVED") {
      if (testInfo.project.name === "desktop-chromium") await page.setViewportSize({ width: 1920, height: 1080 });
      await page.locator("#ticket-conversation").scrollIntoViewIfNeeded();
      await page.screenshot({ path: testInfo.outputPath("staff-ticket-detail.png"), fullPage: true });
    }
  });
}

test("clients can reply to an open ticket", async ({ page }) => {
  const { replies } = await mockHelpDesk(page);
  await page.goto("/client/tickets/ticket-1", { waitUntil: "domcontentloaded" });
  await page.getByPlaceholder("Write a clear response").fill("Here are the updated booking details.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("Here are the updated booking details.", { exact: true })).toBeVisible();
  expect(replies).toEqual(["Here are the updated booking details."]);
});

test("locks a stale conversation after the API rejects a reply to a resolved ticket", async ({ page }) => {
  const { replies } = await mockHelpDesk(page, { resolvedWhileTyping: true });
  await page.goto("/client/tickets/ticket-1", { waitUntil: "domcontentloaded" });
  await page.getByPlaceholder("Write a clear response").fill("Typed before support resolved the ticket.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText(/Replies are disabled/)).toBeVisible();
  await expect(page.getByPlaceholder("Write a clear response")).toHaveCount(0);
  expect(replies).toHaveLength(1);
});

test("staff ticket filters end with an accessible file actions menu", async ({ page }, testInfo) => {
  await mockHelpDesk(page, { role: "operations" });
  await page.goto("/dashboard/tickets", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("combobox", { name: "Status", exact: true })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Priority", exact: true })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Category", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /Export Excel|Download PDF/ })).toHaveCount(0);
  const trigger = page.getByRole("button", { name: "Table actions", exact: true });
  await trigger.focus();
  await trigger.press("ArrowDown");
  const excel = page.getByRole("menuitem", { name: "Export Excel" });
  const pdf = page.getByRole("menuitem", { name: "Download PDF" });
  await expect(excel).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(pdf).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.click();
  await page.getByRole("heading", { name: "Support Tickets", exact: true }).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await trigger.click();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await trigger.click();
  await expect(excel).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("staff-ticket-actions.png"), fullPage: true });
});

test("staff ticket file actions keep the selected filters in both downloads", async ({ page }) => {
  await mockHelpDesk(page, { role: "operations" });
  const exports: URL[] = [];
  await page.route("**/api/v1/support-tickets?**", async (route) => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    const url = new URL(route.request().url());
    const format = url.searchParams.get("format");
    if (!format) return route.fallback();
    exports.push(url);
    expect(route.request().headers().authorization).toBe("Bearer test-token");
    return route.fulfill({
      headers: {
        "access-control-allow-origin": route.request().headers().origin || "*",
        "access-control-allow-credentials": "true",
        "access-control-expose-headers": "Content-Disposition",
        "content-disposition": `attachment; filename="support-tickets.${format}"`,
        "content-type": format === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      },
      body: format === "pdf" ? "%PDF-test-fixture" : "test-workbook-fixture"
    });
  });
  await page.goto("/dashboard/tickets", { waitUntil: "domcontentloaded" });
  await page.getByPlaceholder("Ticket number or subject").fill("Invoice");
  await page.getByRole("combobox", { name: "Status", exact: true }).selectOption("OPEN");
  await page.getByRole("combobox", { name: "Priority", exact: true }).selectOption("URGENT");
  await page.getByRole("combobox", { name: "Category", exact: true }).selectOption("BILLING_ISSUE");
  for (const [label, format] of [["Export Excel", "xlsx"], ["Download PDF", "pdf"]]) {
    await page.getByRole("button", { name: "Table actions", exact: true }).click();
    const pendingDownload = page.waitForEvent("download");
    await page.getByRole("menuitem", { name: label }).click();
    expect((await pendingDownload).suggestedFilename()).toBe(`support-tickets.${format}`);
    await expect(page.getByRole("menu")).toHaveCount(0);
    expect(exports.at(-1)?.searchParams.get("format")).toBe(format);
  }
  expect(exports).toHaveLength(2);
  for (const url of exports) {
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ search: "Invoice", status: "OPEN", priority: "URGENT", category: "BILLING_ISSUE" });
    expect(url.searchParams.has("page")).toBe(false);
    expect(url.searchParams.has("limit")).toBe(false);
  }
});

async function mockRaiseTicket(page: Page, options: { noAccount?: boolean; failDraft?: boolean; emptyTickets?: boolean } = {}) {
  await mockHelpDesk(page);
  const writes: Array<{ method: string; path: string; body: Record<string, unknown> }> = [];
  const shipmentQueries: URL[] = [];
  let draft = {
    id: "draft-1", businessAccountId: "account-1", branchId: "branch-1", category: "OTHER",
    subject: "Saved ticket subject", description: "Details from the saved ticket draft.", relatedShipmentDraftId: null,
    version: 3, createdAt: now, updatedAt: now,
  };
  let savedDraft = false;
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fallback();
    const url = new URL(request.url());
    const path = url.pathname;
    const respond = (json: unknown, status = 200) => route.fulfill({ status, json, headers: {
      "access-control-allow-origin": request.headers().origin || "*",
      "access-control-allow-credentials": "true",
    } });
    if (path.endsWith("/client/dashboard")) return respond({ success: true, accounts: options.noAccount ? [] : [{
      membership: { status: "active", role: "operations" },
      account: { id: "account-1", accountId: "BA-001", status: "active", company: { companyName: "Example Exporters" }, assignedBranch: { _id: "branch-1", name: "Delhi", code: "DEL" } },
      dashboardAccess: { state: "READY", blockers: [] }, bookingAccess: { state: "READY", code: null, message: null },
    }] });
    if (path.endsWith("/client/booked-shipments")) {
      shipmentQueries.push(url);
      const shipment = { id: "shipment-1", swiftlineTrackingNumber: "SWIFT1001", branch: { name: "Delhi", code: "DEL" }, destination: "London", consignee: "Alex Smith", createdAt: now, statusLabel: "In transit", lastScan: null, serviceInfo: "Express" };
      return respond({ success: true, shipments: [shipment, { ...shipment, id: "shipment-blocked", swiftlineTrackingNumber: "SWIFT1002" }], pagination: { total: 2, totalPages: 1 } });
    }
    if (path.endsWith("/client/support-tickets") && request.method() === "GET") return respond({ success: true, tickets: options.emptyTickets ? [] : [{ ...ticket(), relatedShipmentDraftId: "shipment-blocked" }], pagination: { total: 1, totalPages: 1 } });
    if (path.endsWith("/client/support-ticket-drafts") && request.method() === "GET") return respond({ success: true, drafts: savedDraft ? [draft] : [] });
    if (path.endsWith("/support-ticket-drafts/draft-1") && request.method() === "GET") {
      if (options.failDraft) return respond({ success: false, message: "Draft is no longer available." }, 404);
      return respond({ success: true, draft });
    }
    if (request.method() !== "GET" && /\/(support-ticket-drafts|support-tickets)(\/draft-1)?(\/submit)?$/.test(path)) {
      const body = request.postData() ? request.postDataJSON() : {};
      writes.push({ method: request.method(), path, body });
      if (path.endsWith("/support-tickets") || path.endsWith("/submit")) return respond({ success: true, ticket: ticket() });
      draft = { ...draft, ...body, version: draft.version + 1 };
      savedDraft = true;
      return respond({ success: true, draft });
    }
    return route.fallback();
  });
  return { writes, shipmentQueries };
}

test("raise ticket modal shows one field per row and submits the client's automatic account", async ({ page }, testInfo) => {
  const { writes, shipmentQueries } = await mockRaiseTicket(page);
  await page.goto("/client/tickets", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Raise Ticket", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Raise Ticket", exact: true });
  await expect(dialog.getByRole("combobox", { name: "Category", exact: true })).toBeEnabled();
  await expect(page).toHaveURL(/\/client\/tickets\?raise=1$/);
  await expect(dialog.getByText(/Business Account|Assigned Branch/)).toHaveCount(0);
  const category = dialog.getByRole("combobox", { name: "Category", exact: true });
  const shipment = dialog.getByRole("combobox", { name: "Related Shipment", exact: true });
  const subject = dialog.getByRole("textbox", { name: "Subject", exact: true });
  const description = dialog.getByRole("textbox", { name: "Description", exact: true });
  const shipmentHint = "Shipments with a ticket still in progress cannot be selected.";
  await expect(dialog.getByRole("tooltip")).toBeHidden();
  await dialog.getByRole("button", { name: shipmentHint, exact: true }).click();
  await expect(dialog.getByRole("tooltip")).toHaveText(shipmentHint);
  await expect(dialog.getByRole("tooltip")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("shipment-tooltip.png"), fullPage: true });
  await subject.click();
  await expect(dialog.getByRole("tooltip")).toBeHidden();
  const boxes = await Promise.all([category, shipment, subject, description].map((field) => field.boundingBox()));
  for (let index = 1; index < boxes.length; index++) {
    expect(boxes[index]!.y).toBeGreaterThan(boxes[index - 1]!.y + boxes[index - 1]!.height);
    expect(Math.abs(boxes[index]!.x - boxes[0]!.x)).toBeLessThan(2);
    expect(Math.abs(boxes[index]!.width - boxes[0]!.width)).toBeLessThan(2);
  }
  await dialog.getByRole("button", { name: "Raise Ticket", exact: true }).click();
  await expect(dialog.getByText("Select the shipment this issue relates to.")).toBeVisible();
  expect(writes).toHaveLength(0);
  await expect(shipment.locator('option[value="shipment-blocked"]')).toBeDisabled();
  await expect(dialog.getByRole("heading", { name: "Shipment details" })).toHaveCount(0);
  await shipment.selectOption("shipment-1");
  await expect(dialog.getByRole("heading", { name: "Shipment details" })).toBeVisible();
  await expect(dialog.getByText("Alex Smith", { exact: true })).toBeVisible();
  await expect(dialog.getByText("London", { exact: true })).toBeVisible();
  await subject.fill("Track my selected shipment");
  await description.fill("Please confirm when this shipment will arrive.");
  expect(shipmentQueries[0].searchParams.get("businessAccountId")).toBe("account-1");
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  const dialogBox = await dialog.boundingBox();
  expect(dialogBox!.width).toBeLessThanOrEqual(672);
  expect(dialogBox!.y).toBeGreaterThanOrEqual(0);
  expect(dialogBox!.y + dialogBox!.height).toBeLessThanOrEqual(page.viewportSize()!.height);
  await page.screenshot({ path: testInfo.outputPath("raise-ticket-modal.png"), fullPage: true });
  await dialog.getByRole("button", { name: "Raise Ticket", exact: true }).click();
  await expect(page).toHaveURL(/\/client\/tickets\/ticket-1$/, { timeout: 60000 });
  expect(writes).toEqual([{ method: "POST", path: "/api/v1/client/support-tickets", body: {
    businessAccountId: "account-1", category: "TRACKING_ISSUE", relatedShipmentDraftId: "shipment-1",
    subject: "Track my selected shipment", description: "Please confirm when this shipment will arrive.",
  } }]);
});

test("ticket modal saves drafts, survives refresh, resumes and submits with the current version", async ({ page }) => {
  const { writes } = await mockRaiseTicket(page);
  await page.goto("/client/tickets?raise=1", { waitUntil: "domcontentloaded" });
  let dialog = page.getByRole("dialog", { name: "Raise Ticket", exact: true });
  await dialog.getByRole("combobox", { name: "Category", exact: true }).selectOption("OTHER");
  await dialog.getByRole("textbox", { name: "Subject", exact: true }).fill("Draft written in the modal");
  await dialog.getByRole("textbox", { name: "Description", exact: true }).fill("Please follow up on these saved ticket details.");
  await dialog.getByRole("button", { name: "Save Draft", exact: true }).click();
  await expect(page).toHaveURL(/raise=1&draftId=draft-1$/);
  await expect(dialog.getByRole("button", { name: "Save Draft", exact: true })).toBeEnabled();
  await page.reload({ waitUntil: "domcontentloaded" });
  dialog = page.getByRole("dialog", { name: "Raise Ticket", exact: true });
  await expect(dialog.getByRole("textbox", { name: "Subject", exact: true })).toHaveValue("Draft written in the modal");
  await dialog.getByRole("button", { name: "Close raise ticket" }).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: "Resume", exact: true }).click();
  await expect(dialog.getByRole("textbox", { name: "Subject", exact: true })).toHaveValue("Draft written in the modal");
  await dialog.getByRole("textbox", { name: "Subject", exact: true }).fill("Updated draft from resume");
  await dialog.getByRole("button", { name: "Raise Ticket", exact: true }).click();
  await expect(page).toHaveURL(/\/client\/tickets\/ticket-1$/, { timeout: 60000 });
  expect(writes.map(({ method, path }) => [method, path])).toEqual([
    ["POST", "/api/v1/client/support-ticket-drafts"],
    ["PUT", "/api/v1/client/support-ticket-drafts/draft-1"],
    ["POST", "/api/v1/client/support-ticket-drafts/draft-1/submit"],
  ]);
  expect(writes[1].body).toMatchObject({ version: 4, businessAccountId: "account-1", subject: "Updated draft from resume" });
});

test("ticket modal guards unsaved edits on close and offers saving a draft", async ({ page }) => {
  const { writes } = await mockRaiseTicket(page);
  await page.goto("/client/tickets?raise=1", { waitUntil: "domcontentloaded" });
  const dialog = page.getByRole("dialog", { name: "Raise Ticket", exact: true });
  await dialog.getByRole("textbox", { name: "Subject", exact: true }).fill("Keep this unfinished ticket");
  await dialog.getByRole("button", { name: "Close raise ticket" }).click();
  const prompt = page.getByRole("dialog", { name: "Unsaved changes", exact: true });
  await prompt.getByRole("button", { name: "Stay On Page" }).click();
  await expect(dialog.getByRole("textbox", { name: "Subject", exact: true })).toHaveValue("Keep this unfinished ticket");
  await page.keyboard.press("Escape");
  await expect(prompt).toBeVisible();
  await prompt.getByRole("button", { name: "Save As Draft" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("Keep this unfinished ticket", { exact: true })).toBeVisible();
  expect(writes).toHaveLength(1);
});

test("old raise-ticket links open the modal and empty-ticket action uses it too", async ({ page }) => {
  await mockRaiseTicket(page, { emptyTickets: true });
  await page.goto("/client/tickets/new?draftId=draft-1", { waitUntil: "domcontentloaded" });
  const dialog = page.getByRole("dialog", { name: "Raise Ticket", exact: true });
  await expect(page).toHaveURL(/\/client\/tickets\?raise=1&draftId=draft-1$/);
  await expect(dialog.getByRole("textbox", { name: "Subject", exact: true })).toHaveValue("Saved ticket subject");
  await dialog.getByRole("button", { name: "Close raise ticket" }).click();
  await page.getByRole("link", { name: "Raise Ticket", exact: true }).click();
  await expect(dialog.getByRole("textbox", { name: "Subject", exact: true })).toHaveValue("");
  await expect(dialog.getByRole("combobox", { name: "Category", exact: true })).toBeEnabled();
  await dialog.getByRole("button", { name: "Close raise ticket" }).click();
  await expect(page.getByRole("link", { name: "Raise Ticket", exact: true })).toBeFocused();
});

test("ticket modal blocks saving and submitting when account or draft cannot be loaded", async ({ page }) => {
  const { writes } = await mockRaiseTicket(page, { noAccount: true });
  await page.goto("/client/tickets?raise=1", { waitUntil: "domcontentloaded" });
  const dialog = page.getByRole("dialog", { name: "Raise Ticket", exact: true });
  await expect(dialog.getByRole("alert")).toContainText("Your business account is unavailable");
  await expect(dialog.getByRole("button", { name: "Raise Ticket", exact: true })).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "Save Draft", exact: true })).toBeDisabled();
  await dialog.getByRole("button", { name: "Close raise ticket" }).click();
  await mockRaiseTicket(page, { failDraft: true });
  await page.goto("/client/tickets?raise=1&draftId=draft-1", { waitUntil: "domcontentloaded" });
  await expect(dialog.getByRole("alert")).toHaveText("Draft is no longer available.");
  await expect(dialog.getByRole("button", { name: "Raise Ticket", exact: true })).toBeDisabled();
  expect(writes).toHaveLength(0);
});
