import { expect, test } from "playwright/test";

const slug = "profile-test";
const base = `/portal/${slug}`;

for (const role of ["OPERATOR_ADMIN", "OPERATIONS", "FINANCE", "CLIENT"] as const) {
  test(`${role} edits their own profile inside the operator layout`, async ({ page }) => {
    const profilePath = role === "CLIENT" ? `/api/v1/operators/${slug}/profile` : "/api/v1/profile";
    const profileRequests: string[] = [];
    let user = {
      id: "507f1f77bcf86cd799439001", firstName: "Asha", lastName: "Rao", name: "Asha Rao",
      email: "asha@example.test", phone: "+919876543210", role: "client", userStatus: "active",
      isVerified: true, emailVerifiedAt: null, lastLogin: null, createdAt: null,
      assignedBranches: [], hasProfileImage: false, staffProfile: null
    };
    await page.route("**/api/v1/**", async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
      if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: {
        "access-control-allow-origin": request.headers().origin ?? "*",
        "access-control-allow-headers": "authorization,content-type",
        "access-control-allow-methods": "GET,PATCH,OPTIONS"
      } });
      if (path.endsWith("/auth/refresh")) return json({ success: true, accessToken: "operator-profile-test-token" });
      if (path === `/api/v1/operators/${slug}/me`) return json({
        success: true, operator: { id: "507f1f77bcf86cd799439011", slug, companyName: "Profile Test Cargo" },
        membership: { role, assignedBranches: [] }, access: { mode: "MEMBER", readOnly: false }
      });
      if (path === "/api/v1/profile" || path === `/api/v1/operators/${slug}/profile`) {
        profileRequests.push(`${request.method()} ${path}`);
        if (path !== profilePath) return json({ success: false, message: "Wrong profile scope" }, 403);
        if (request.method() === "PATCH") {
          user = { ...user, ...request.postDataJSON() };
          user.name = `${user.firstName} ${user.lastName}`;
        }
        // Staff must not render unrelated shared business accounts in this workspace.
        const businessAccounts = role === "CLIENT" ? [] : [{ id: "unrelated", company: { companyName: "Unrelated shared account" } }];
        return json({ success: true, message: "Profile saved.", user, businessAccounts });
      }
      return json({ success: false, message: "No profile fixture" }, 404);
    });

    await page.goto(`${base}/profile`);
    await expect(page.getByRole("heading", { name: "My Details", exact: true })).toBeVisible();
    await expect(page.locator(".operator-topbar")).toBeVisible();
    await expect(page.getByText("Unrelated shared account", { exact: true })).toHaveCount(0);
    if (role !== "CLIENT") await expect(page.getByRole("heading", { name: "Operator details", exact: true })).toBeVisible();
    await page.getByLabel("Account profile and options", { exact: true }).click();
    await expect(page.getByRole("link", { name: "My profile", exact: true })).toHaveAttribute("href", `${base}/profile`);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByLabel("First Name", { exact: false }).fill("Anita");
    await page.getByRole("button", { name: "Save Changes", exact: true }).click();
    await expect(page.getByText("Profile saved.", { exact: true })).toBeVisible();
    await expect(page.getByText("Anita", { exact: true })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`${base}/profile$`));
    expect(profileRequests).toContain(`PATCH ${profilePath}`);
    expect(profileRequests.every((entry) => entry.endsWith(profilePath))).toBe(true);
    await page.reload();
    await expect(page.getByText("Anita", { exact: true })).toBeVisible();
  });
}
