# Operator portal UI and workflow review

Review dates: 21–24 December 2026 (IST). Scope: the local operator UI changes and their compatibility with existing workflows. Production was not changed. Earlier results below describe their respective review stage; the final verification section records the latest checks.

## Bugs and issues found first

| Priority | Finding | Resolution |
| --- | --- | --- |
| Accepted existing test-data issue | The supplied local administrator's existing phone is also used by another user. Saving only its name returns HTTP 409 because the unchanged phone fails the existing uniqueness check. A reread confirmed the original name/phone remain intact. | The owner subsequently accepted this existing duplicate in the test environment and waived cleanup as a deployment prerequisite. Keep uniqueness validation unchanged. No phone records were edited. Successful real profile save on this particular fixture was not verified; use a clean test identity to check that path. |
| Medium | Staff's My profile left the operator layout, and the operator profile route accepted clients only. | As requested, all verified operator members now open their own profile inside the operator layout. Staff retain the existing personal-profile API; clients retain the tenant-scoped API. Unrelated shared business-account cards are hidden for staff in this view. Backend access rules are unchanged. |
| Medium | Failed workspace checks other than 401/404 still mounted workspace pages, causing secondary API requests and misleading screens. | Show the existing retry notice for failed checks. Preserve the authenticated canonical-slug redirect path. |
| Medium | Sidebar group buttons changed `aria-expanded` without hiding their links. | Group visibility now follows the button state; collapsed icon navigation stays usable. |
| Medium | Mobile navigation lacked a focus trap, Escape dismissal, focus restoration, background isolation, and document scroll locking. | Reuse `useDialog`; mark the drawer as modal, make the background inert, restore scrolling/focus on close, and close it when resizing to desktop. Remove the visibility animation that prevented initial focus. |
| Medium | The booking chart's absolutely positioned accessibility labels could escape its horizontal scroller after resizing to a phone width. | Make the chart scroller their positioning container. |
| Low | Icon-only links lost their accessible names after sidebar collapse. | Give navigation links and quick actions explicit accessible names. |
| Low | The header displayed a search input with no search behavior. | The 24 December follow-up replaces workspace headings with functional page/booked-shipment search. Existing page searches retain their behavior. |
| Low | The persistent account dropdown could stay open after choosing a link within the operator workspace. | Dismiss it when an account action is selected. |
| Low | Legacy page padding and the new shell stacked together; a broad rule also forced every direct child of `main` to full width. | Normalize only the workspace page frames and their known inner containers. Preserve form, grid, table, and dialog layouts. |
| Low | A shared 1440 px page/header cap left large empty margins on wide screens. | Make the page frame and header fluid across the available workspace width, retaining responsive gutters and nested dialog/control limits. |
| Low | At tablet widths with the sidebar visible, the overview banner's minimum column width squeezed the heading and action buttons into a narrow strip. | Stack the hero until the larger desktop breakpoint and use flexible columns. |
| Low | The overview date used the viewer's default timezone while shipment dates use IST, so overseas viewers could see a different calendar day. | Format the overview date explicitly in `Asia/Kolkata`. |
| Low | Generic dialog styling also targeted full-screen backdrops. | Apply panel styling only to dialog panels; preserve overlays and navigation. |
| Low | Dark mode reduced contrast on the yellow primary action and page heading; the calendar icon stayed dark. | Restore navy action text, a light heading, and inherited icon color. |
| Low | Saving company branding did not refresh the persistent header/sidebar until a reload. | Send a workspace-scoped branding event after a successful save; refresh the displayed name and logo. Revoke replaced object URLs. |
| Low | The profile loading indicator was fixed across the viewport and could overlap the sidebar. | Keep it centered below the heading in the content column. |
| Test maintenance | Some existing tests expected the previous dashboard region, administrator/contact headings, or the former header frame. | Assert the current workspace CTA, headings, and aligned content edges while retaining workflow checks. |

## Final verification — 24 December 2026

The user authorized the connected test database and local environment. Connected integration checks use unique `sl_operator_*` databases on the configured MongoDB connection, assert their database names, and clean up those databases. The app's existing `swiftline` database is not the integration-test target. Email delivery is disabled in the test process; carrier calls are blocked by the booking checks. The normal local application remains on ports 3000/5000; compiled browser fixtures use an isolated build and port 3001.

| Check | Latest result |
| --- | --- |
| Operator backend policy/service tests | 68 passed across 19 suites, 20 files; no skips. |
| Offline booking integration on a temporary local replica set | 1 passed. |
| Connected MongoDB integration tests | 9 passed, 6 files; no skips. Covers branch/user isolation, home permissions, contact recipients, invitation activation/acceptance/reissue, booking retry, PDFs, amendment, cancellation reversal, and manifest. Temporary databases cleaned up. |
| Backend build | Passed. |
| Frontend operator helper tests | 8 passed. |
| Own-profile desktop/mobile regression | 8 passed across administrator, operations, finance, and client. Save/reload remains inside the workspace and uses the correct endpoint. |
| Scoped ESLint, optimized frontend build, standalone TypeScript | Passed. |
| Full compiled operator browser coverage | All 148 distinct scenarios have passing results across runs. Initial run: 142 passed and 6 stale-assertion failures in 9.1 minutes. After assertion corrections, all 38 scenarios in the affected account/user/shipment files passed in 2.3 minutes. This was an affected-file rerun, not a second complete 148-case run. One worker, no retries. |
| Real local browser workflows with supplied test accounts | Passed sign-in and 24 permitted page views: 15 administrator and 9 client. Both roles navigated through page and real shipment search; empty search exposed zero options. Client staff-directory access returned 403. No unexpected API failures or JavaScript errors were recorded in the page sweep. |
| Real layout and shared-portal regression | Every swept operator frame filled all 1680 available pixels at a 1920 px viewport, with `max-width: none` and no horizontal overflow. Mobile 375 px home/drawer checks passed for both identities. Administrator's normal Swiftline client profile still loaded at `/client/profile`. Screenshots were reviewed. |
| Real profile save | The administrator's name-only save correctly returned 409 for its existing duplicate phone; original name/phone verified unchanged. Owner accepts this existing test-data conflict. Successful real save on that fixture is unverified; browser fixtures cover successful save/reload for all four roles. |

The new profile test initially used `Save` instead of the existing `Save Changes` button label; its selector was corrected and all eight cases passed. This was a test error. The six full-suite failures were ambiguous Workspace home selectors in account/user pages and obsolete 1440 px expectations in shipment details. Assertions now target page content and verify fluid frame dimensions. No application behavior was changed to satisfy those obsolete expectations.

Operations and finance use automated UI/database coverage only, as explicitly chosen by the owner. Real-account checks did not book/cancel shipments, alter credit/payments/tracking, send messages, or edit phone data. Database integrations exercised financial/document transitions only in their isolated test databases with email delivery disabled. Actual mailbox delivery, production environment values/indexes, and deployed storage/job behavior remain outside this local verification.

Final scoped test-file lint, standalone TypeScript after the assertion changes, and whitespace checks passed. Removed only the build-generated TypeScript include entries from this validation. The temporary port-3001 compiled server was stopped; existing user development services on ports 3000/5000 were preserved. No deployment, commit, or push was performed.

## Design changes

All `/portal/[operatorSlug]` pages inherit the shared navy sidebar/header, Swiftline yellow primary actions, restrained card surfaces, consistent page gutters, borders, controls, tables, and light/dark themes. This covers the overview, business accounts and rate cards, branches and branch profiles, users, shipment lists/details/drafts, manifests, tracking, credit, amendments, cancellations, contact/queries, settings, and client profile.

The header contains workspace search and the signed-in identity/role. The sidebar supports grouped navigation, compact icon navigation, and a mobile drawer. A skip link opens the focusable content area. The overview has a useful banner fallback when no image is available. Theme rules stay scoped to operator containers.

Header identity follow-up: the sidebar uses the logo and a fixed **Operator portal** label instead of repeating the company name/email. The profile button displays the signed-in email on wide screens; the user's name remains in the dropdown. The header's former company/workspace headings were superseded by the 24 December search described below. Company and profile data were not rewritten.

Follow-up validation: all 22 home/settings browser scenarios passed on desktop and mobile Chromium (3.1 minutes), including an email-shaped company name with a different user name, generic sidebar branding, account-menu identity, focus restoration, theme/responsive layouts, and live shell branding refresh. Scoped ESLint and `npx tsc --noEmit` passed. The optimized production build and full browser suite were not rerun for this presentation follow-up.

No dependencies, API contracts, database schemas, pricing calculations, booking transitions, or financial mutations were added by this review. The user's existing changes, including the cancellation queue loading change, were retained.

## Earlier workflow compatibility evidence (21–22 December)

The shared layout applies to all 28 operator route pages. Browser coverage exercises the main role-based navigation, account review/onboarding, settings, users, rates, shipment booking/listing, manifests, credit, amendments, cancellations, tracking, support, and workspace entry paths. This is not a claim that every action on every page has been tested.

| Check | Result |
| --- | --- |
| Backend workspace access, tenant context, support, account/credit/document access, and shipment policy tests | 39 passed across 11 suites. |
| Offline shipment booking integration with an isolated local MongoDB replica set | Passed. Booking retry produced one invoice/charge/event/ledger entry; document PDFs, amendment, cancellation reversal, manifest, and tenant recipients were checked. No carrier calls were made. |
| Frontend support, invitation routing, and operator branch helper tests | 8 passed. |
| Fresh development-browser rerun covering corrected failures and responsive/theme/navigation cases | 34 passed on desktop and mobile Chromium. |
| Full operator browser suite against the optimized local build | 126 passed in 7.2 minutes: 63 desktop and 63 mobile Chromium scenarios, one worker, no retries. |
| Optimized frontend build | Passed using an isolated `.next-operator-review-build` directory and one page-generation worker. |
| Standalone TypeScript check | `npx tsc --noEmit` passed after the build. |
| Scoped ESLint and whitespace checks | Passed: changed TypeScript/TSX files plus the new shell/sidebar, and `git diff --check`. Git emitted only LF/CRLF normalization notices. |

The first development-browser run had 115 passing and 11 failing cases. The failures exposed outdated headings/frame expectations, ambiguous labels around the two booking forms, an assertion against the intentionally hidden mobile sidebar, and forced checkbox clicks that could hit the development indicator. Those tests were corrected and their workflow assertions retained; all affected cases passed in the fresh rerun.

Browser tests use mocked APIs. The separate offline database integration verifies real backend workflow execution against temporary local data. Neither establishes deployed email delivery, storage durability, tenant migration/index state, or live production configuration.

The main implementation is in the shared [workspace shell](frontend/src/components/operators/OperatorWorkspaceShell.tsx), [sidebar](frontend/src/components/operators/OperatorWorkspaceSidebar.tsx), [header](frontend/src/components/operators/OperatorPortalHeader.tsx), [route stylesheet](frontend/src/app/portal/[operatorSlug]/operator-workspace.css), and [availability boundary](frontend/src/components/operators/OperatorWorkspaceAvailabilityBoundary.tsx). Responsive and keyboard regression coverage is in [operator-home.spec.ts](frontend/e2e/operator-home.spec.ts); failure/retry coverage is in [operator-workspace-entry.spec.ts](frontend/e2e/operator-workspace-entry.spec.ts).

## Production recommendation

### Wide-screen layout follow-up

Removed the shared 1440 px maximum width from the operator page frame and header. Pages now fill the available area beside either sidebar size, with existing 12/24/32 px responsive gutters. Nested dialog, search-control, and readable-text limits remain in place. The installed Tailwind theme provides container sizes through 7xl, and this project has no 8xl container definition; using `max-w-8xl` would not provide an intentional width cap here.

Validation: six focused browser scenarios passed (desktop/mobile Chromium), including home at 375–2560 px in both themes, Settings at 1920/2560 px with expanded/compact sidebar, and the existing settings save/logo/dialog workflow. Width assertions check that page/header frames span their available content area and Settings keeps 32 px desktop padding. The 2560 px Settings screenshot was visually reviewed. Scoped ESLint, TypeScript, and whitespace checks passed. The optimized build/full suite was not repeated for this CSS/layout refinement.

### Header search follow-up — 24 December 2026

The workspace/company headings in the operator header have been replaced with a working page and shipment search. Page suggestions reuse role-aware navigation and permitted quick actions. Booked-shipment suggestions reuse the existing client/staff list APIs with their tenant, assigned-branch, and client-account restrictions. Requests are debounced, limited to five matches, abortable, and protected against stale results. The dropdown supports keyboard selection, Escape/outside dismissal, loading/empty/error states, and retry. Phone layouts place search on a separate row. Search does not mutate shipments or include saved drafts. No backend contract or authorization policy changed.

Search follow-up validation: the optimized frontend build, standalone `npx tsc --noEmit`, scoped ESLint, and whitespace checks passed. All 30 focused home/settings/search scenarios passed against the optimized local build in 2.3 minutes (15 desktop, 15 mobile Chromium, one worker, no retries). Coverage includes permitted page matching, staff/client shipment endpoints, keyboard and pointer selection, one-character queries, errors/retry, clear/Escape, stale query protection, outside dismissal, responsive themes, branding, and navigation regression. Desktop/mobile screenshots were inspected; the dark-mode search input surface was corrected.

Empty-query refinement: focusing or clearing the search now shows only a compact **Search pages or shipments.** hint, with no suggested options. Whitespace-only input also stays empty, and arrow/Enter keys cannot select an unrequested page. All eight focused desktop/mobile search cases passed in a fresh development run, plus scoped ESLint and TypeScript. An earlier run had one navigation assertion exceed its eight-second window; its trace recorded an 8.235-second destination request, and the rerun passed without changing the assertion timeout. The optimized build/full suite was not repeated for this small rendering refinement.

The initial development run had 28 passes and two outside-click test failures because its target heading was covered by the open dropdown. The test now clicks an exposed area, and both cases passed in the fresh compiled-build run. Browser APIs were mocked; the complete historical 126-case suite and live staging isolation checks were not rerun for this feature. Manual acceptance remains pending in UI-13 of the linked test guide. No deployment or backend source change was performed, and the temporary local server was stopped.

The covered UI and isolated operator workflows are compatible with the changes. The owner accepts the existing duplicate-phone test fixture and does not require its cleanup for deployment; this waiver does not count as a successful real profile-save test. Use a clean test identity for that manual check and keep uniqueness validation unchanged. The local results do not verify deployed configuration, migrations/indexes, storage, email delivery, or end-to-end production behavior; complete the release checks below before deployment.

No backend source changes, production data writes, deployment, commit, or push were performed. Temporary build-generated TypeScript configuration entries were removed, and the local validation server was stopped. Existing user changes were preserved.

## Production acceptance steps

Use the [manual browser test guide](docs/operator-portal-manual-test-guide.md) for change-by-change steps, expected results, the 28-route page sweep, and a manual results template. Its manual checks remain unexecuted until a tester records them.

1. In staging, sign in separately as operator administrator, operations, finance, and client. Open every sidebar destination in both themes. Verify the company name, role, active link, and permitted actions.
2. Test at phone, tablet, laptop, and wide desktop widths. Open/close the drawer by keyboard and pointer; collapse navigation groups/sidebar; resize while the drawer is open. Check table scrolling, page scrolling, dialogs, and the final form action buttons.
3. Create and approve a business account with verified KYC and an active assigned branch. Configure its rates and credit. Create a shipment draft, save, reopen, book once, and retry the same booking. Verify one invoice/charge, the internal AWB/label, and tenant-specific recipients.
4. Generate a manifest and invoice/customs documents, update tracking, request/apply an amendment, and request/review a cancellation. Reconcile the invoice, credit ledger, credit note, and any recorded external settlement. Test individual counter-payment bookings separately.
5. With two operator tenants and a Swiftline account, check denied cross-company URLs and unauthorized branch/account records. Confirm client and finance restrictions and support read-only behavior, including support expiry.
6. Save the operator name/logo and rename the workspace URL. Verify immediate branding refresh and canonical routing. Test expired sessions, an unavailable operator, and an API failure; retry must recover without exposing the workspace prematurely.
7. Before release, verify the deployed tenant ownership and required indexes, backend/frontend feature flags, durable document storage, transactional email/outbox/jobs, environment values, monitoring, and rollback against the existing [deployment guide](docs/operator-portal-production-deployment-guide.md). Its historical production observations are not evidence of today's deployed state.
8. Smoke-test the existing Swiftline staff/client portals after the frontend build because portal theme routing and the shared root layout are part of the user's changes.

Use approved test identities and isolated staging data for these steps. Local browser fixtures do not verify the deployed database, storage, email delivery, or production environment.
