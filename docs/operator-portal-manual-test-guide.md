# Operator workspace manual acceptance guide

Use this guide only in an approved local or staging environment with synthetic accounts, documents, shipments, invoices, and payments.

Updated 28 December 2026 for operator QR payments, wallet top-ups, and removal of the operator credit facility. Earlier UI findings: [Operator portal review report](../OPERATOR_PORTAL_REVIEW_REPORT.md). Feature plan and rollout boundary: [Operator QR and wallet plan](operator-qr-wallet-plan.md).

**Manual execution status: not run by this document update.** The earlier automated results are recorded in the review report. Record actual manual results below; do not copy automated passes into the manual checklist.

## What changed and what needs testing

| Change or fix | Browser checks |
| --- | --- |
| Shared Swiftline sidebar/header and consistent page spacing across all 28 operator routes | UI-01, UI-02 and the page sweep |
| Sidebar groups now hide/show their links; compact navigation retains accessible names | UI-03 |
| Mobile drawer now traps focus, isolates the background, locks scrolling, closes on Escape and restores focus | UI-04 |
| Phone-width chart overflow and squeezed tablet overview corrected; banner fallback added | UI-05 |
| Dark-mode heading, primary-button text, calendar icon, and dialog surfaces corrected | UI-02, UI-05, UI-07 |
| Sidebar identity no longer repeats email; account menu shows name/email/role and closes after navigation | UI-06 |
| Every operator member's own profile stays in the operator layout, with the existing role-appropriate profile API | UI-06 |
| Company name/logo refresh in the persistent shell after saving | UI-08 |
| Profile loading indicator stays below its heading inside the content column | UI-09 |
| Failed workspace availability checks hide the workspace and offer retry; canonical slug routing preserved | UI-10, UI-11 |
| Overview date now uses IST | UI-12 |
| Header workspace headings replaced with functional page and booked-shipment search | UI-13 |
| Branch QR setup, operator Payments page, wallet top-ups, verification and recoveries | Workflow 4 and page sweep |
| Business bookings use branch QR, wallet or split funding; individual bookings retain staff cash | Workflows 5 and 6 |
| Operator credit pages and controls are removed; business bookings/financial amendments stay blocked until Payments activation, while staff individual cash bookings remain available | Pre-activation checks and Workflows 5–7 |

The payment workflow uses operator-scoped activation metadata. Swiftline wallet flags do not activate it. Before activation, Payments shows that launch is pending, `/credit` redirects to Payments, and business bookings or charge-changing amendments are blocked. Staff can still record cash for individual walk-in bookings. After activation, business booking and settlement workflows use operator QR/wallet payments; historical financial documents remain available through permitted history routes.

## Suggested test order

1. Before activation, confirm Payments shows a pending state, `/credit` redirects to Payments, no operator credit controls or credit APIs remain, business bookings/charge-changing amendments are blocked, and staff individual cash bookings still work.
2. For activated payment workflows, confirm the test environment contains the reviewed code and the named operator has passed the read-only fresh-start audit and approved migration. The local implementation checks did not deploy or activate it.
3. Run UI-01 through UI-13 as operator administrator, then repeat role-specific checks as operations, finance, and client.
4. Sweep the page checklist in both themes. Test the representative long-form/table/dialog pages on a real phone as well as desktop browser emulation.
5. Complete workflow sections 1–10 below with real staging APIs and approved test identities.
6. Record failures and sign-off. A blocked or untested critical workflow is not a pass.

## Test identities and setup

Prepare these active test identities:

- one Swiftline platform administrator;
- one operator administrator;
- one operator operations user;
- one operator finance user when finance access is included in the pilot;
- one client owner linked to an approved operator business account and assigned branch; and
- one existing Swiftline client for regression checks.

Also prepare a second operator tenant with a separate account/branch for isolation checks, and two branches in the first operator with appropriately scoped memberships. Support checks require a platform administrator to grant an approved, temporary read-only support session.

Have the environment owner confirm the backend uses the approved test MongoDB database and the operator launch policy is active. Do not toggle Swiftline wallet flags to enable an operator. `NEXT_PUBLIC_OPERATOR_PORTAL_ENABLED` must be set when building the frontend; restarting an old frontend build does not change its bundled flag. Record the operator slug for denial and bookmark checks; normal entry must work without manually pasting it.

Record the frontend/backend build identifiers, browser/version, operating system, tester, date, and timezone. Use separate browser profiles or private windows for each role to avoid mixing sessions. Prepare an approved account with active branch and rates, a fresh zero-opening wallet, a saved shipment draft, a booked shipment, and an account with no shipments. Include short and long company/account names and a synthetic logo.

Use browser responsive mode at CSS widths **375, 768, 1024, 1280, 1920, and 2560 px**, then repeat the phone checks on an actual device. Also check desktop at 200% zoom. Desktop Chrome/Edge and the actual mobile browser used by staff are the minimum practical targets; include Safari if it is supported in your rollout.

## UI-01 — Shared layout and navigation

1. Sign in normally and open the operator home. Confirm the company name and role match the account being tested.
2. Follow each permitted sidebar link and open a record detail, edit page, and saved draft. Refresh a nested URL and use browser Back/Forward.
3. Check that the header/sidebar remain consistent, the selected link follows the page, and Dashboard is highlighted only on the home page. Related detail pages may retain their parent link highlight.
4. Scroll to the bottom of a long list and booking form. Confirm the final row, pagination, Save/Continue buttons, and error messages remain reachable.
5. Using the keyboard, focus the first page control after a fresh load. Activate **Skip to workspace content** when it appears.

**Pass:** no duplicate shell, stacked page padding, clipped content, wrong active link, or inaccessible last action. The skip link moves focus into the content. At wide desktop widths the content area scrolls; below 1280 px document-level scrolling is expected.

## UI-02 — Theme, widths, and long content

1. Toggle light/dark using the header switch. Navigate to another operator page, refresh, and check the selection persists.
2. At every width listed above, check the home, shipment list/detail, booking form, users, settings, and Payments page. Repeat a long company name and a long table value.
3. Check headings, yellow buttons, muted text, input text/placeholders, borders, disabled controls, validation messages, and visible keyboard focus rings.
4. Scroll tables horizontally inside their table area where needed. Scroll the whole page vertically and test 200% desktop zoom.
5. At 1920/2560 px, open Settings and home with the sidebar expanded, then collapsed. Confirm the page body and header span all available space beside the sidebar, with only 32 px desktop padding on each side. There should be no large centered margins caused by the former 1440 px page cap. Dialogs and search controls may retain their own smaller widths.

**Pass:** readable content in both themes; no page-wide sideways scrolling, overlapping controls, squeezed headings, or clipped actions. Inner table/chart horizontal scrolling is allowed. Long header text may truncate while the full company identity remains available elsewhere in the workspace.

## UI-03 — Sidebar groups and compact mode

1. At desktop width, click **Operations**, then **Accounts** (or **Account** for a client). Collapse and expand each group.
2. While a group is collapsed, press Tab through the sidebar. Its hidden links must not receive focus.
3. Expand the groups, click **Collapse sidebar**, then navigate using the remaining icons. Expand it again.
4. Inspect an icon link in the browser Accessibility pane, or use a screen reader. Check its name describes its destination, including the Create shipment quick action where available.

**Pass:** group links actually disappear/reappear; compact icons remain usable and named; navigation still opens the correct workspace pages. An administrator sees Users/Individual rates, while operations, finance, and client do not. Finance has no Create shipment quick action. Client queries are available to administrator/operations; the client has Contact us and its own Rate card instead.

These checks describe navigation visibility, not complete authorization. Verify direct URL and branch/account access separately in the workflow checks.

## UI-04 — Mobile drawer and keyboard behavior

1. At 375 px, scroll the page partway down. Open the hamburger menu.
2. Confirm focus moves inside the drawer. Press Tab and Shift+Tab repeatedly through its controls.
3. Try scrolling and clicking the background page. Then press Escape.
4. Confirm focus returns to the menu button and the page can scroll again. Repeat dismissal with the close button, outside backdrop, and a navigation link.
5. Reopen the drawer, resize to 1440 px, then return to phone width.

**Pass:** focus stays inside the open drawer; the background cannot be operated or scrolled; dismissal restores normal interaction. Resizing to desktop removes the modal state and scroll lock. Returning to phone width leaves the drawer closed. No invisible overlay blocks the page.

## UI-05 — Home overview, chart, and banner

1. Check home at 375, 768, and especially **1024 px** with the sidebar visible, then at 1280/1920 px.
2. Confirm the heading and Create shipment/Track shipment actions have readable width. Follow the available actions.
3. With no banner configured, confirm the fallback explains that a banner can be added. With a test banner configured, confirm the image renders without stretching or covering actions.
4. Scroll the booking chart horizontally on a phone and resize from desktop to phone. Check the page does not become wider than the screen.
5. Check empty data and account-scoped client data as well as a populated administrator home.

**Pass:** the hero stacks at smaller widths, the chart stays within its container, and headings/icons/buttons remain readable in both themes. Empty data does not produce a broken layout. Available banner-management actions respect the role.

## UI-06 — Header and account menu

1. Confirm the sidebar shows the logo and **Operator portal**, without a company name or email. The header shows **Search pages or shipments…** instead of workspace headings. The profile button uses the signed-in email on wide screens; open it to see the user's name, email, and role. Check phone mode too, where the button may show only its avatar. Page-level search/filter inputs should still work.
2. As administrator, operations, finance, and client, open **My profile**. Confirm the URL is `/portal/<operatorSlug>/profile` and the operator header/sidebar remain visible. Edit your test name or phone, save, and reload to confirm persistence. Restore the original details afterward. Staff should see their operator role and no unrelated Swiftline business-account cards; clients should see only their operator account information.
   - The owner accepts the connected test administrator's existing duplicate-phone conflict. Its 409 is expected and does not verify successful profile saving. Use a clean test identity for save/reload acceptance; do not change another user's phone or weaken validation to complete the test.
3. Confirm the menu sits above content and closes after choosing a link. Open/close the menu by keyboard and test an outside click/Escape.
4. Confirm permitted Settings, notifications, and workspace switching actions still work. Sign out at the end of the role's test session.

**Pass:** no lingering menu over the destination page; no popover hidden behind cards; no incorrect company/role or loss of existing header actions. The role subtitle may be hidden on narrow screens to save space.

## UI-07 — Forms, dialogs, overlays, and errors

1. Open a business-account review, shipment status editor, amendment/cancellation review, or another permitted dialog.
2. Check its panel, backdrop, and buttons in both themes and on a phone. Tab through controls; reach the final action; cancel/close it.
3. Submit a required field empty, then correct it. Check the validation message is readable and submission recovers.
4. Repeat with a long booking form and confirm its field widths, grouped sections, dropdowns, and bottom actions still fit.

**Pass:** only the dialog panel has card styling; the backdrop still covers the workspace correctly; no full-screen white card, hidden button, clipped menu, or blocked interaction after closing. Existing validation and cancel behavior remain intact.

## UI-08 — Branding without reloading

1. Record the test operator's current name/logo. As its administrator, open Settings and save a different synthetic company name.
2. Confirm the successful name save persists after reloading Settings. The header keeps its search bar and the sidebar keeps its **Operator portal** label; neither should repeat the saved name/email. Navigate to another operator page and check again.
3. Upload a supported synthetic logo. After the successful save, confirm the sidebar updates without a page reload. Replace it once more and refresh.
4. In a separate session for operator B, confirm operator A's branding is absent. Test a failed save using invalid input; the shell must not display an unsaved value as a successful change.
5. Restore the original test branding through Settings.

**Pass:** successful branding updates reach the persistent shell; failed saves do not announce success; no broken logo or cross-operator branding. Existing pages/documents keep their intended branding behavior; verify newly generated PDFs in workflow section 5.

## UI-09 — Profile loading position

1. Open Users and use each permitted View action. Also open a branch user's read-only profile.
2. With browser network throttling enabled, reload a profile to observe loading. Restore normal network speed afterward.
3. Check desktop and phone widths, including dark mode.

**Pass:** the spinner is below the profile heading and centered inside the content column, without covering the sidebar/header. The profile eventually loads or shows its existing error state. Read-only profiles do not gain edit controls.

## UI-10 — Workspace failure and recovery

Run these tests on the approved environment only. Use DevTools Network with Preserve log; do not paste session tokens or cookies into a report.

1. Load the workspace normally and identify its request ending in `/api/v1/operators/<slug>/me`.
2. Use browser request blocking for that request only, then reload the page. Do not block the entire application/API origin.
3. Confirm a centered **Workspace overview unavailable** notice replaces the shell. Inspect the Network log: the failed check must not mount the underlying settings/list page and start its data requests. Authentication refresh requests are separate.
4. Remove the block and click **Try again**. Confirm the correct workspace loads normally. Disable request blocking before continuing.
5. With administrator/developer assistance, exercise genuine expired-session (401), denied-access (403), unavailable-workspace (404), and server-error (500) test responses. Do not change production access or trigger a real service outage to create these conditions.

**Pass:** a terminal 401 shows **Your session has ended**; 404 shows **This workspace is unavailable right now**; 403/500 show **Workspace overview unavailable**. The shell and protected page content remain hidden while the check fails. Retry recovers after service/access is restored; Sign in returns through normal authentication. If the auth client refreshes an expired token successfully, remaining in the workspace is expected—use a terminal failed session to verify the 401 notice.

## UI-11 — Workspace URL rename and scope

1. In an isolated test operator, bookmark home and a nested page. Record the original slug.
2. As administrator, rename the workspace URL through Settings using a unique test slug.
3. Follow the updated URL. Open the old bookmark while signed in with the same authorized identity.
4. Confirm canonical routing leads to the current operator workspace without a redirect loop or generic failure page. Refresh the new nested URL.
5. With a foreign operator identity, attempt the same bookmarks. Restore the original test slug if the test plan requires it.

**Pass:** authorized canonical-slug handling remains intact; the new URLs work; a slug change does not grant another tenant access. Never use a production operator for this test.

## UI-12 — IST overview date

1. Note the current date in India. Open the operator overview and compare its displayed date.
2. Use a browser test profile/timezone override for a timezone behind India and reload. Compare the overview date again; restore your normal timezone afterward.
3. When possible, repeat near an India/overseas calendar-day boundary, or ask the developer for a controlled browser-clock test.

**Pass:** the overview date follows Asia/Kolkata in every viewer timezone and agrees with IST-based shipment dates. A test where both timezones share the same calendar date alone does not prove the boundary fix.

## UI-13 — Header page and shipment search

1. Focus the empty header search. Confirm only a compact **Search pages or shipments.** hint appears, with no page/shipment options. Repeat after clearing a query or entering only spaces. Type **tracking page**, then use Arrow Down and Enter to open Tracking. Repeat with a pointer/touch selection.
2. As administrator, search **users** and **company settings**. As client/finance, confirm administrator-only destinations and Create shipment actions are not introduced by search. Support sessions must retain their read-only navigation restrictions.
3. Type a known booked AWB, then a sender or recipient name supported by the existing shipment list search. Confirm the **Shipments** results show the correct AWB, recipient, and status. Select a result and check the detail page belongs to the current operator and permitted branch/account.
4. In a client session, search an AWB from a different account. In branch-scoped staff and other-operator sessions, repeat with unauthorized test shipments. Confirm no foreign result or detail is exposed.
5. Quickly replace one query with another, clear the field, press Escape, click outside, and navigate away. Check that old results do not return, Escape keeps input focus, and selecting a result clears/closes the dropdown.
6. Test an unknown query and a failed shipment request on staging. Page results should remain usable; **Retry shipment search** should recover after service returns. Empty/one-character queries should not request shipment data.
7. Repeat at 375 px, 768 px, desktop widths, both themes, and with a keyboard. On a phone the search uses its own header row; all header actions must remain reachable. Check long AWBs/names and dropdown scrolling.

**Pass:** results are grouped as Pages and Shipments, keyboard/touch selection opens the intended destination, no page-wide overflow or stale results, and the server's existing tenant/branch/account restrictions remain effective. Shipment search currently covers **booked shipments**, displays up to five matches, and needs at least two characters. It does not search saved drafts or change shipment data.

## Page sweep — shared layout coverage

For each permitted destination, mark light desktop, dark desktop, and phone results. Open record pages from existing links; replace IDs with synthetic records rather than typing literal placeholders. Some destinations apply only to particular roles or support sessions.

| Pages under `/portal/<slug>` | Minimum action |
| --- | --- |
| Home | Check hero, KPIs, chart, recent shipment link, empty state. |
| `/business-accounts`, `/business-accounts/new`, `/business-accounts/<accountId>` | Search/list, open form, validation, review panel and document preview. |
| `/business-accounts/<accountId>/rate-card` | Open assigned account rates; save only as a permitted test administrator. |
| `/branches`, `/branches/new`, `/branches/<branchId>`, `/branches/<branchId>/edit` | Open list/detail/create/edit and reach final buttons. |
| `/branches/<branchId>/users/<membershipId>` | Open read-only profile and observe loading. |
| `/users`, `/users/<audience>/<membershipId>` | Open both permitted audience tabs and their View actions. |
| `/shipments`, `/shipments/new`, `/shipments/<draftId>`, `/shipments/drafts/<draftId>` | Filter, open booked detail, start/save/reopen draft; check both account and individual booking forms where permitted. |
| `/manifests`, `/tracking` | Select records and generate a test manifest; search tracking and follow a result. |
| `/payments` | Check role-scoped account access, wallet balances, top-up history, transaction ledger and staff verification queues. |
| `/credit` | Confirm it redirects to Payments both before and after activation; inspect historical statements only through permitted read-only history routes. |
| `/amendments`, `/cancellations` | Load queue, filter, open review; check loading, empty, error and refresh states without duplicate submissions. |
| `/rate-card`, `/rate-card/individual` | Check client resolved rates and administrator individual-rate editor separately. |
| `/contact`, `/queries`, `/queries/<queryId>` | Submit a synthetic client query, then open it as eligible operator staff. |
| `/settings`, `/profile` | Save test branding; open each member role's own profile inside the operator layout and verify permitted fields. |

The following sections test existing business workflows. Run them after the UI checks, rather than treating an attractive page as proof that its actions work.

For audit entries, outbox queues, duplicate financial records, carrier-call absence, or data not exposed in an authorized browser view, ask the environment owner to supply supporting evidence. Mark the check Blocked if that evidence is unavailable; successful page rendering alone does not verify it. Invitation acceptance must include actual receipt in the approved test mailbox and use of the delivered link.

## 1. Registry and suspension

1. Sign in as the Swiftline platform administrator and open the operator registry.
2. Confirm the test operator is active and its current company name and slug are correct.
3. Suspend the operator with a test reason.
4. Confirm an existing operator staff or client session can no longer use the workspace and no new operator notice is queued.
5. Confirm the suspension audit entry and closed support sessions.
6. Reactivate the operator and confirm access returns.

## 2. Login and workspace discovery

1. Sign in as the operator-only administrator without entering a portal URL. Confirm login opens its sole active operator workspace.
2. Sign in as the operator-only client. Confirm login opens the client workspace directly and does not expose the Swiftline client dashboard.
3. For an identity with multiple memberships, confirm login opens the workspace chooser and each listed workspace is valid.
4. Confirm the operator client header has no workspace switch action when there is no other accessible workspace.
5. Attempt a direct URL for another operator. Confirm access is denied without revealing tenant data.

## 3. Operator setup

1. As operator administrator, review company details, slug, logo, banners, invoice branches, branches, users, and profiles.
2. Create a synthetic business account, complete KYC review, approve it, deactivate it, and reactivate it.
3. Confirm the account name is used in selectors and tables and the assigned branch is correct.
4. Invite a synthetic client owner. Accept the invitation once and confirm the same token cannot be reused.
5. Confirm operations and finance users see only actions allowed by their route permissions.

## 4. Pricing and payments

Operator accounts can use Payments at **Approved** with verified KYC. Reactivation restores the prior status, so returning to Approved is expected. Confirm that approved clients can top up and spend, while suspended or unverified accounts cannot; Swiftline still requires Active.

1. Configure a synthetic operator rate card and verify the client sees only its resolved account rate card without an account selector.
2. Before the payment workflow is activated, run the named-operator read-only wallet fresh-start audit and resolve every blocker. Do not reset balances through a page load or ordinary request.
3. As operator administrator, configure primary and backup QR accounts for the branch, including images. Confirm clients see only active, usable QR accounts and that a QR change makes old payment details stale.
4. As an eligible business client, open Payments and choose **Add wallet funds** at the top right. Confirm the modal opens, closes with Escape, restores focus, and fits a mobile screen. Submit a wallet top-up using synthetic amount and UTR. Confirm provisional funds are available immediately and the entry remains pending verification.
5. As operations or operator administrator, verify only after checking the receiving bank entry. Confirm approval does not credit the wallet a second time. Test duplicate UTR and rejection; resolve a resulting recovery explicitly.
6. Confirm finance can inspect payment queues but cannot approve or reject them. Confirm client users without financial membership cannot see wallet details or top up.
7. Confirm account balances, ledger entries, receipts, refunds and payment history belong only to the operator account, and no operator request uses Swiftline Razorpay configuration.

## 5. Booking and documents

1. As the client, choose Create shipment. Confirm the authenticated business account and branch are resolved automatically.
2. Book a synthetic shipment. Confirm an operator AWB, internal label, tax invoice, and shipment invoice are created without a carrier request.
3. Confirm the tax invoice Bill To name and address use the business account or approved contact fallback.
4. Confirm current operator logo and invoice branch data appear on newly generated documents.
5. Preview permitted KYC documents and download labels and invoices according to role.
6. Confirm booking notices and email outbox recipients include the booking client and eligible administrator or operations users in the same operator, with no Swiftline staff recipient.
7. Record the booked shipment ID/AWB, invoice number, charge, and before/after wallet balance. Retry the same booking and confirm it reuses the booking without duplicate financial entries or notices. Do not create another shipment as a substitute for an idempotency check.
8. For a client QR booking, confirm it can proceed while the transfer is pending and the invoice remains unverified. Confirm dispatch tracking can proceed while pending, then a rejected payment blocks dispatch until recovery is explicitly resolved.

## 6. Operator staff booking

1. As operator administrator or operations staff, start a shipment.
2. Confirm the business-account selector shows account names.
3. Select an account and confirm its branch is selected automatically.
4. Book using the business wallet, branch QR, and wallet-plus-QR remainder. Before booking, enter a UTR and edit the parcel weight: the QR should refresh after saving, retain the UTR, and never remain loading indefinitely. Use **Use another QR** below the UPI ID to switch between configured accounts. Repeat the document, wallet, notification, and tenant checks from the client booking.
5. Where individual booking is permitted, test it separately with synthetic contact details and a recorded staff cash or branch QR payment. Confirm business wallet values do not appear in the individual form and both forms continue correctly.

## 7. Shipment operations

1. Confirm the operator shipment list, filters, pagination, parcel hover details, and select-all control work at desktop and narrow widths.
2. Open shipment details and verify consignor, consignee, KYC, documents, parcel data, goods, weight, amount, and tracking timeline.
3. Submit an amendment as the client. Test a positive difference using wallet and branch QR, then have staff approve or reject it. Confirm holds and releases happen once.
4. Submit a cancellation as the client and review it with a synthetic fee. Confirm wallet-funded refunds return to that wallet, external refunds enter payout verification, and pending QR claims do not create cash refunds.
5. Create an account manifest and a combined operator manifest where permitted.
6. Add a manual tracking event. Confirm the current event and prior milestones render correctly and the client sees only customer-visible events.
7. Track by AWB and permitted sender or recipient search, then open the shipment detail link.
8. With two branches and two operators, open a copied shipment/account/document URL from an unauthorized session. Confirm no foreign record or file contents are disclosed. Test direct URLs even when the related navigation control is hidden.
9. For cancellation and amendment, compare the displayed fee, revised invoice/credit note, ledger change, final status, and history with the approved test case. Refresh the queue after completion; it must not remain loading or offer the completed action as a new pending review.

## 8. Contact Us and home pages

1. As the client, submit Contact Us with contact details, reason, message, and an AWB when relevant.
2. Confirm the query appears only in that operator's query page.
3. Confirm email recipients are the operator's eligible administrator and operations users, not Swiftline staff.
4. Check the operator and client home pages for role-appropriate KPIs, charts, banners, and recent shipments.
5. Confirm client metrics and recent shipments include only its own account and assigned branch data.

## 9. Swiftline regression boundary

Using separate Swiftline test identities, verify existing:

- client and staff login destinations;
- business account and branch access;
- shipment booking and carrier behavior;
- invoices, labels, KYC documents, and downloads;
- credit, payments, ledger, amendments, cancellations, manifests, and tracking; and
- Swiftline notifications and email recipients.

Operator records must not appear in Swiftline pages, and Swiftline records must not appear in operator pages.

## 10. Responsive and failure checks

Repeat workspace home, settings, account, branch, users, shipment list/detail, booking, Payments, manifests, tracking, queries, and profiles at phone, tablet, and desktop widths. Confirm keyboard focus, dialogs, dropdowns, tables, scroll containers, loading states, errors, and empty states remain usable without page-level horizontal overflow.

Also confirm invalid IDs, a foreign slug, a suspended tenant, an inactive membership, and a foreign document return safe errors without tenant details.

## Record the result

For every section, record tester, role, environment, build identifier, pass/fail, and evidence. For failures, include the page or API path, expected behavior, actual behavior, and a redacted screenshot or response. Never record passwords, invitation tokens, signed document URLs, production customer data, or unredacted KYC documents.

Copy this table into your test-run notes and add one row for each UI case, each page-sweep row, and each workflow section. Use **Not run**, **Pass**, **Fail**, **Blocked**, or **N/A with reason**. Record viewport sizes in CSS pixels.

| Case | Role / test account | Browser / viewport / theme | Expected result | Actual result | Status | Evidence / issue |
| --- | --- | --- | --- | --- | --- | --- |
| UI-01 | | | Shared shell, correct active link and reachable actions | | Not run | |
| UI-04 | | | Trapped focus, locked background, restored interaction | | Not run | |
| UI-08 | | | Saved branding appears without reload | | Not run | |
| UI-10 | | | Failed check hides shell; retry recovers | | Not run | |
| UI-13 | | | Permitted pages/booked shipments, selection and recovery | | Not run | |
| Workflow 5 | | | One booking/invoice/charge and correct documents | | Not run | |

Failure example: `UI-05 / operations / Chrome / 1024 px / dark — expected readable overview heading; actual heading clipped behind banner. Reproduced after reload. Screenshot attached; no customer data.` Include the navigation steps and whether the issue survives reload. Browser console or Network errors are useful supporting evidence when available, but redact credentials and sensitive response bodies.

## Completion and release decision

- Run all 13 UI cases, the page sweep for applicable roles, and workflow sections 1–10. An unavailable role or test fixture is Blocked, not N/A solely because it was unavailable.
- Resolve any cross-tenant/branch data exposure, incorrect permissions, duplicate booking/charge, incorrect invoice/ledger, failed critical submission, or inaccessible critical action before release.
- Retest each fix on the affected browser/role/theme and repeat its related workflow. Record any accepted cosmetic issue with its owner.
- Restore test branding/slugs/statuses, remove request blocking/throttling/timezone overrides, and sign out of test sessions.
- Record the tester and acceptance owner, exact build identifiers, remaining issues, and the rollout decision. The deployment owner must separately complete the [production deployment guide](operator-portal-production-deployment-guide.md); this browser checklist does not verify production infrastructure.
