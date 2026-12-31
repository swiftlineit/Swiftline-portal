import { expect, test, type Page, type Route } from "playwright/test";

const branchId = "507f1f77bcf86cd799439022";
const staffId = "507f1f77bcf86cd799439033";
const email = "new.staff@swiftline.test";
const token = "a".repeat(64);

type Options = {
  role?: "admin" | "hr";
  send?: (route: Route) => Promise<void>;
  verify?: (route: Route) => Promise<void>;
  create?: (route: Route) => Promise<void>;
};

async function setup(page: Page, options: Options = {}) {
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/auth/refresh")) return route.fulfill({ json: { success: true, accessToken: "staff-test" } });
    if (path.endsWith("/auth/me")) return route.fulfill({ json: { success: true, user: { _id: "507f1f77bcf86cd799439011", email: "admin@swiftline.test", name: "Staff Admin", role: options.role ?? "admin", userStatus: "active", hasSeenWelcome: true, assignedBranches: [] } } });
    if (path.endsWith("/users/branches/options")) return route.fulfill({ json: { success: true, branches: [{ id: branchId, name: "Test Branch", code: "TST" }] } });
    if (path.endsWith("/users/staff/email-otp/request")) {
      if (options.send) return options.send(route);
      return route.fulfill({ json: { success: true, expiresInSeconds: 600, resendInSeconds: 60 } });
    }
    if (path.endsWith("/users/staff/email-otp/verify")) {
      if (options.verify) return options.verify(route);
      return route.fulfill({ json: { success: true, verifiedEmail: route.request().postDataJSON().email, verificationToken: token, expiresInSeconds: 1800 } });
    }
    if (path.endsWith("/users/staff")) {
      if (options.create) return options.create(route);
      return route.fulfill({ status: 201, json: { success: true, user: { _id: staffId } } });
    }
    if (path.endsWith(`/users/${staffId}`)) return route.fulfill({ json: { success: true, user: { _id: staffId, email, firstName: "Test", lastName: "Staff", role: "operations", userStatus: "active", assignedBranches: [], isVerified: true, staffProfile: null } } });
    return route.fulfill({ json: { success: true, notifications: [], unreadCount: 0, items: [], count: 0, sessions: [], releases: [] } });
  });
  await page.goto("/dashboard/users/new");
  await expect(page.getByRole("button", { name: "Send OTP", exact: true })).toBeVisible();
}

async function fillCode(page: Page, code = "012345") {
  await page.getByRole("textbox", { name: "Enter OTP", exact: true }).fill(code);
}

async function verify(page: Page, capture = false) {
  await page.locator('input[type="email"]').fill(email);
  await page.getByRole("button", { name: /^(Send OTP|Resend OTP)$/ }).click();
  if (capture) {
    await expect(page.getByRole("button", { name: "Verify email", exact: true })).toBeVisible();
    const emailBox = await page.locator('input[type="email"]').boundingBox();
    const otpBox = await page.getByRole("textbox", { name: "Enter OTP", exact: true }).boundingBox();
    expect(emailBox).not.toBeNull();
    expect(otpBox).not.toBeNull();
    expect(Math.abs(emailBox!.width - otpBox!.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(emailBox!.height - otpBox!.height)).toBeLessThanOrEqual(1);
    if (test.info().project.name === "desktop-chromium") expect(Math.abs(emailBox!.y - otpBox!.y)).toBeLessThanOrEqual(1);
    await page.getByRole("heading", { name: "Personal details", exact: true }).locator("../../..").screenshot({ path: test.info().outputPath("email-otp-controls.png") });
  }
  await fillCode(page);
  await page.getByRole("button", { name: "Verify email", exact: true }).click();
  await expect(page.getByText("Email verified", { exact: true })).toBeVisible();
}

async function fillRequiredDetails(page: Page) {
  await page.getByLabel(/First name/).fill("Test");
  await page.getByLabel(/Last name/).fill("Staff");
  await page.getByLabel(/^Phone/).fill("9876543210");
  await page.getByLabel(/Date of joining/).fill("2026-12-01");
  await page.locator('input[autocomplete="new-password"]').fill("StaffPassw0rd!");
  await page.getByLabel(/Aadhaar number/).fill("234567890123");
  await page.getByRole("checkbox", { name: "TST - Test Branch" }).check();
  await page.locator('input[type="file"][accept="application/pdf,image/jpeg,image/png"]').first().setInputFiles({ name: "aadhaar.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\nfixture") });
}

test("requires email verification and submits its proof with the existing staff form", async ({ page }) => {
  test.setTimeout(90_000);
  let submitted = "";
  await setup(page, { create: async (route) => {
    submitted = route.request().postDataBuffer()?.toString() ?? "";
    await route.fulfill({ status: 201, json: { success: true, user: { _id: staffId } } });
  } });
  await expect(page.getByRole("button", { name: "Create Staff", exact: true })).toBeDisabled();
  const emailBox = await page.locator('input[type="email"]').boundingBox();
  const sendBox = await page.getByRole("button", { name: "Send OTP", exact: true }).boundingBox();
  const birthBox = await page.getByLabel("Date of birth", { exact: true }).boundingBox();
  const phoneBox = await page.getByLabel(/^Phone/).boundingBox();
  expect(emailBox).not.toBeNull();
  expect(sendBox).not.toBeNull();
  expect(birthBox!.y).toBeLessThan(emailBox!.y);
  expect(phoneBox!.y).toBeLessThan(emailBox!.y);
  expect(Math.abs(emailBox!.width - sendBox!.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(emailBox!.height - sendBox!.height)).toBeLessThanOrEqual(1);
  if (test.info().project.name === "desktop-chromium") expect(Math.abs(emailBox!.y - sendBox!.y)).toBeLessThanOrEqual(1);
  await fillRequiredDetails(page);
  await verify(page, true);
  await expect(page.getByRole("button", { name: "Create Staff", exact: true })).toBeEnabled();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  expect(overflow).toBe(false);
  await page.screenshot({ path: test.info().outputPath("verified-staff.png"), fullPage: true });
  await page.getByRole("button", { name: "Create Staff", exact: true }).click();
  await expect.poll(() => submitted).toContain('name="verificationToken"');
  // The first detail navigation compiles a separate route on the dev server.
  await expect(page).toHaveURL(new RegExp(`/dashboard/users/${staffId}$`), { timeout: 45_000 });
  expect(submitted).toContain('name="verificationToken"');
  expect(submitted).toContain(token);
  expect(submitted).toContain('filename="aadhaar.pdf"');
});

test("HR can verify staff email while the admin role remains unavailable", async ({ page }) => {
  await setup(page, { role: "hr" });
  await expect(page.getByRole("combobox").first().locator('option[value="admin"]')).toHaveCount(0);
  await verify(page);
  await expect(page.getByRole("button", { name: "Create Staff", exact: true })).toBeEnabled();
});

test("email changes clear verification while case and surrounding spaces preserve it", async ({ page }) => {
  await setup(page);
  await verify(page);
  await page.locator('input[type="email"]').fill(` ${email.toUpperCase()} `);
  await expect(page.getByText("Email verified", { exact: true })).toBeVisible();
  await page.locator('input[type="email"]').fill("changed@swiftline.test");
  await expect(page.getByText("Email verified", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Create Staff", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Send OTP", exact: true })).toBeEnabled();
});

test("ignores stale send and verify responses after an email changes away and back", async ({ page }) => {
  let releaseSend!: () => void;
  let releaseVerify!: () => void;
  const sendGate = new Promise<void>((resolve) => { releaseSend = resolve; });
  const verifyGate = new Promise<void>((resolve) => { releaseVerify = resolve; });
  let sendCount = 0;
  let verifying = false;
  await setup(page, {
    send: async (route) => {
      if (++sendCount === 1) await sendGate;
      await route.fulfill({ json: { success: true, expiresInSeconds: 600, resendInSeconds: 0 } });
    },
    verify: async (route) => {
      verifying = true;
      await verifyGate;
      await route.fulfill({ json: { success: true, verifiedEmail: email, verificationToken: token, expiresInSeconds: 1800 } });
    }
  });
  const input = page.locator('input[type="email"]');
  await input.fill(email);
  await page.getByRole("button", { name: "Send OTP", exact: true }).click();
  await expect.poll(() => sendCount).toBe(1);
  await input.fill("changed@swiftline.test");
  await input.fill(email);
  const sendResponse = page.waitForResponse("**/users/staff/email-otp/request");
  releaseSend();
  await sendResponse;
  await expect(page.getByRole("textbox", { name: "Enter OTP", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Send OTP", exact: true }).click();
  await fillCode(page);
  await page.getByRole("button", { name: "Verify email", exact: true }).click();
  await expect.poll(() => verifying).toBe(true);
  await input.fill("changed@swiftline.test");
  await input.fill(email);
  const verifyResponse = page.waitForResponse("**/users/staff/email-otp/verify");
  releaseVerify();
  await verifyResponse;
  await expect(page.getByText("Email verified", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Create Staff", exact: true })).toBeDisabled();
});

test("wrong codes preserve details and documents and allow recovery", async ({ page }) => {
  let tries = 0;
  await setup(page, { verify: async (route) => {
    if (++tries === 1) return route.fulfill({ status: 400, json: { success: false, code: "STAFF_EMAIL_OTP_INCORRECT", message: "Incorrect email verification code. Please try again." } });
    await route.fulfill({ json: { success: true, verifiedEmail: email, verificationToken: token, expiresInSeconds: 1800 } });
  } });
  await fillRequiredDetails(page);
  await page.locator('input[type="email"]').fill(email);
  await page.getByRole("button", { name: "Send OTP", exact: true }).click();
  await fillCode(page);
  await page.getByRole("button", { name: "Verify email", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Incorrect email verification code" })).toBeVisible();
  await expect(page.getByLabel(/First name/)).toHaveValue("Test");
  await expect(page.getByRole("link", { name: "Preview aadhaar.pdf" })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Create Staff", exact: true })).toBeDisabled();
  await fillCode(page, "123456");
  await page.getByRole("button", { name: "Verify email", exact: true }).click();
  await expect(page.getByText("Email verified", { exact: true })).toBeVisible();
});

test("delivery errors keep creation blocked and show the resend cooldown", async ({ page }) => {
  await setup(page, { send: async (route) => { await route.fulfill({ status: 503, json: { success: false, code: "STAFF_EMAIL_OTP_DELIVERY_FAILED", message: "The verification email could not be sent.", resendInSeconds: 60 } }); } });
  await page.locator('input[type="email"]').fill(email);
  await page.getByRole("button", { name: "Send OTP", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "could not be sent" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Resend in/ })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Create Staff", exact: true })).toBeDisabled();
});

test("code expiry and resend replace the code while preserving form values", async ({ page }) => {
  await page.clock.install();
  await setup(page);
  await page.getByLabel(/First name/).fill("Preserved");
  await page.locator('input[type="email"]').fill(email);
  await page.getByRole("button", { name: "Send OTP", exact: true }).click();
  await fillCode(page);
  await expect(page.getByRole("button", { name: /Resend in/ })).toBeDisabled();
  await page.clock.fastForward(601_000);
  await expect(page.getByText("Code expired. Send a new code.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Verify email", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Resend OTP", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Enter OTP", exact: true })).toHaveValue("");
  await expect(page.getByLabel(/First name/)).toHaveValue("Preserved");
});

test("verified proof expires locally and server rejection preserves documents for re-verification", async ({ page }) => {
  await page.clock.install();
  await setup(page, { create: async (route) => { await route.fulfill({ status: 400, json: { success: false, code: "STAFF_EMAIL_VERIFICATION_REQUIRED", message: "Email verification is missing or expired. Verify the email again." } }); } });
  await fillRequiredDetails(page);
  await verify(page);
  await page.clock.fastForward(1_801_000);
  await expect(page.getByRole("button", { name: "Create Staff", exact: true })).toBeDisabled();
  await expect(page.getByText("Email verification expired. Send a new code.", { exact: true })).toBeVisible();
  await verify(page);
  await page.getByRole("button", { name: "Create Staff", exact: true }).click();
  await expect(page.getByRole("button", { name: "Create Staff", exact: true })).toBeDisabled();
  await expect(page.getByRole("alert").filter({ hasText: "Verify the email again" }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Preview aadhaar.pdf" })).toHaveCount(1);
  await expect(page.getByLabel(/First name/)).toHaveValue("Test");
});
