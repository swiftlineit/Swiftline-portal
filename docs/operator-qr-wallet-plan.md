# Operator workspace: replace credit with static QR payments and business wallets

Date: 26 December 2026
Status: implemented locally as of 28 December 2026. Operator Payments remains gated by each operator's database activation policy. This document retains the original source review and agreed design as historical context; it is not evidence of production deployment. Current browser checks are listed in [the manual test guide](operator-portal-manual-test-guide.md).

## Scope

Replace operator credit funding with branch static QR payments and business-account wallet top-ups. Cover staff/client booking, amendments, cancellations, payment verification, documents, notifications and account history. Preserve operator internal AWBs, labels, rates and tracking rules.

Swiftline booking, wallet, QR, amendment, cancellation, permissions, flags and financial launch records must keep their existing behavior. An operator balance must never fund Swiftline shipments or another operator's shipments, including when the same user belongs to both workspaces.

## Original source-review findings and risks

These describe the starting point before implementation, rather than outstanding defects in the completed operator Payments workflow.

1. **Business booking still selects credit funding.** `operatorShipment.controller.ts` passes `BUSINESS_ACCOUNT` for business bookings and `ADMIN_DIRECT` for staff individual bookings. `dpdShipment.service.ts` explicitly treats operator business funding as legacy billing and excludes operator bookings from its general managed-funding path. Removing the Credit page alone cannot replace this funding path.
2. **Existing Swiftline wallets deliberately reject operators.** `wallet.controller.ts`, `wallet.service.ts` and `walletTopUp.service.ts` enforce that boundary. `walletCutover.service.ts` also excludes operators and uses the Swiftline launch policy. Do not remove these guards or run the Swiftline fresh-start script for operators.
3. **Amendments and cancellations share financial code.** Operator wrappers delegate to shared controllers/services; `amendmentBilling.service.ts` explicitly excludes operator tenants from its prepaid business path. Cancellation approval still asks for credit-settlement confirmation. New bookings, amendment increases, reductions and cancellations need a coherent operator payment policy.
4. **Operator branch QR routes and screens are missing.** `BranchPaymentQr` already has tenant ownership and primary/backup slots, but the operator router does not expose configuration. Existing Swiftline QR configuration uses global staff roles; operator authorization must use tenant membership and assigned branches.
5. **Existing test credit and customer advances need an explicit transition.** The user confirmed that production has only test operator accounts and authorized a fresh start. Retire the selected operator's old test credit/advance balances through an audited transition; do not carry them into the new wallet. This source review has not independently audited production records. Preserve historical evidence and do not mark old invoices paid or reset balances implicitly.
6. **Swiftline currently permits provisional spending.** New wallet submissions make funds available before bank review; direct QR submission can allow booking before verification. Matching this policy requires rejection holds, spending restrictions and explicit recovery, as well as successful-payment screens.
7. **Receiving-account evidence must survive QR changes.** The current wallet top-up model stores a payee snapshot; the direct shipment QR model has no corresponding receiving-account snapshot fields. The operator flow should capture QR configuration ID/version, branch, payee and UPI details for booking and amendment payments. Any additive shared-schema fields must remain optional for existing Swiftline records.

## Confirmed decisions

| Decision | Confirmed policy | Source |
| --- | --- | --- |
| Booking/spending before verification | Match Swiftline: immediate use, with holds and explicit recovery if rejected | User confirmed, 26 December 2026 |
| Existing credit dues and advances | Fresh start for existing test operator accounts; new wallet starts at zero, without transferred credit or advances | User confirmed there are no real operator accounts in production, 26 December 2026 |
| QR configuration | Operator administrator configures the branch QR | User confirmed, 26 December 2026 |
| Staff cash | Keep existing authorized staff cash payments | User confirmed, 26 December 2026 |

The fresh start applies to operator test financial balances only. Keep operator accounts, branches, rates, users, shipments, invoices and historical financial evidence. Close old test credit through an explicit audit adjustment, not deletion or fabricated payment. Swiftline balances and launch records remain untouched. New operator business accounts also start with a zero wallet.

Proposed permissions follow Swiftline's pattern: operator administrator and assigned operations review payments; finance reads financial activity. This must be enforced using operator membership, not the shared user's global role. Existing business-account booking and financial member permissions remain distinct. Any change to who may verify funds needs explicit agreement.

## Proposed workflows

### Branch QR configuration

- Operator administrator opens **Branches > Branch details > Payment QR**.
- Configure one primary and an optional backup QR: payee name, UPI ID, image and optional short instruction. Allow explicit activation/deactivation.
- Resolve and validate the branch within the authenticated operator. Never show a Swiftline QR as a fallback. If no valid QR is available, explain which branch needs configuration and disable QR submission.
- Validate image content, size and type; retain private storage and authenticated access. Record configuration changes and actor in the operator audit trail.
- Save the displayed receiving-account version with each submission. If configuration changes before submission, require refreshed details before accepting it. A later QR replacement must not rewrite earlier payment evidence.

### Business wallet top-up

- Financially authorized client members open **Payments > Add funds**, scan their assigned branch QR and submit amount plus UTR/reference.
- Each business account owns one operator wallet with total, held and available funds. Branch ownership remains recorded on top-ups and payments.
- Show pending, verified and rejected states in history. Entering a UTR is a payment claim; bank receipt is confirmed only by an authorized reviewer.
- Make submitted funds provisionally spendable immediately. Verify without a second credit, reverse unused funds on rejection and create recoveries for affected spent/reserved allocations. Resolve active holds atomically; never release a hold into funds already reversed. Explicit recovery settlement is required; a later top-up must not silently settle it.
- Start wallets at zero under the operator launch policy. Historical test credit/advances do not become wallet funds.

### Shipment booking

- Staff and eligible clients keep the existing booking form and server pricing. Replace credit capacity with a compact payment selector: **Branch QR** or **Business wallet**. Offer wallet plus QR remainder for business accounts, matching Swiftline's split-payment behavior.
- Individual bookings use branch QR and existing authorized staff cash. Individual customers do not receive business wallets. Preserve the existing eligibility of counter cash rather than broadening it to new roles or account types.
- QR request amount, wallet contribution, price revision and target shipment come from the server. Reject stale quotes, cross-account references, duplicate UTRs and client-supplied funding/status overrides.
- Wallet booking reserves funds, completes the debit with successful booking and releases funds on a definite failure. Retrying returns the existing result. An uncertain outcome retains the hold for reconciliation.
- Keep the existing internal-label booking action. Operator payments must not invoke Swiftline carrier credentials, carrier bookings or payment gateways.
- Keep shipment status and payment verification status separate. QR submission permits immediate booking while bank verification is pending. Pending verification must never be presented as confirmed bank receipt or a verified paid invoice. Rejected payment must block permitted dispatch/document actions through a server-enforced payment hold until recovery is resolved.
- Record staff cash collection exactly once and preserve the existing retry/repair behavior; no client cash option or unrecorded paid booking.

### Amendments

- Preserve existing eligibility and operator review rules, including the restriction after parcel collection.
- For an increase, create a priced amendment and secure the additional amount through wallet or branch QR. Staff approval applies only the secured, current price difference; never fall back to credit.
- Wallet funds remain held until approval; rejection releases them once. A rejected amendment with money already received needs an auditable refund/available-funds outcome, rather than simply discarding its payment.
- Zero-price changes need no payment. Reductions refund only actual remaining collected funding, respecting earlier refunds. An unpaid historical credit allocation is not refundable cash.
- Mixed funding refunds return the remaining wallet contribution to the same operator business wallet first; the external portion enters verified payout review. No automatic credit to a Swiftline wallet.

### Cancellations and refunds

- Retain operator cancellation review, internal shipment status and existing fee controls. Replace credit-settlement wording with a payment/refund summary.
- Calculate the net refundable amount after the approved fee. Return wallet-funded value to the same wallet; handle external QR/cash value through recorded payout and verification.
- Pending or rejected QR claims must not create a cash refund merely because a shipment was booked. Reconcile actual collections, outstanding recoveries and existing payouts before settlement.
- Preserve tax invoices, fee invoices, credit notes and payment history. A tax credit note is a financial document and remains relevant even after the borrowing facility is removed.

## UI plan

Keep the current full-width navy/yellow operator shell, search and navigation. Remove **Credit** and all operator credit-limit/request/overdue borrowing controls. Keep **Payments** visible, with access and payment actions gated by the operator-specific activation flag.

| Surface | Proposed content |
| --- | --- |
| Client Payments | Compact available/held balance, Add funds action, Transactions and Top-ups tabs, linked receipts/invoices |
| Staff Payments | Account search, branch/status filters, transactions and balances according to role |
| Payment verification | Shipment QR, Wallet top-ups, Refunds; Recoveries shown when applicable |
| Branch details | Primary QR card and optional backup, concise edit form, preview and active state |
| Booking review | Amount due, small payment selector, wallet availability, one existing booking action |
| Amendment review | Price difference, secured/pending funding, approve/reject actions |
| Dashboard | Wallet availability for clients; pending payment/refund work for staff, replacing credit metrics |

Use short labels, clear empty/error states and progressively disclosed details. On narrow screens, stack cards and use accessible payment sheets/dialogs. Tables may scroll within their own container; the page must not overflow. Preserve visible focus, keyboard dismissal, loading prevention and confirmation of consequential review actions. Do not add promotional paragraphs or repeat large balance cards throughout the workspace.

## Implementation boundaries

- All new APIs live under `/api/v1/operators/:operatorSlug`; UI stays under `/portal/:operatorSlug`.
- Add operator payment/QR/wallet controllers, routes and services using the existing project conventions. Reuse existing tenant-owned financial models and suitable validated utilities; avoid a second unrelated ledger or new dependencies.
- Keep Swiftline wallet controllers, global routes, wallet flags and launch key unchanged. Operator enablement and launch metadata must be independent and scoped to the selected operator.
- Shared models already include `tenantId`; verify their deployed indexes before reuse. Any additive metadata needed for operator evidence must not change legacy Swiftline validation/default behavior.
- Shared booking, amendment and cancellation code needs narrowly guarded operator integration points. Keep the Swiftline execution path unchanged and verify it with regression tests; avoid a broad financial refactor or copying the entire Swiftline subsystem.
- Keep new payment API clients separate from Swiftline clients. Reuse visual primitives or add optional injected adapters only where their defaults preserve existing consumers; operator dialogs must never call a `/client` or `/dashboard` payment endpoint accidentally.
- Validate tenant, branch, account, membership, payment target and amount on every list/detail/write/download/review request. Apply the same scope to private storage, receipts, exports, audit records, notifications and scheduled work. Platform support remains read-only.
- Use integer paise, transactional balance/event updates, conditional version checks and stable idempotency keys. Share the existing tenant-scoped UTR namespace across operator top-ups, booking and amendment QR payments. Verify the actual unique index, not just a readiness setting.

## Delivery phases

1. **Audit the confirmed fresh start.** Build a read-only, named-operator audit of test credit balances/advances, open statements, reservations, pending amendments/cancellations, existing wallet data and indexes. Use the confirmed zero-opening policy; identify and reconcile pending work before applying the transition. Production scope must remain explicit even though the existing operator accounts are test accounts.
2. **Payment foundation.** Add operator-only enablement and launch policy, branch QR configuration, payment reference protection, authorization and transactional wallet events. Keep the new workflow disabled until the coordinated feature is complete.
3. **Booking and top-ups.** Implement real staff/client QR and wallet booking, split payments, bank review, idempotent retries, receipts, provisional funding and explicit recovery. Preserve authorized staff cash payments.
4. **Amendments and refunds.** Complete additional payments, holds/releases, reductions, cancellations and external payout review. Historical shipment handling must follow the confirmed credit transition policy.
5. **UI and credit retirement.** Add Payments screens and role-specific dashboards, update search/navigation/account details, remove operator credit requests/approvals/borrowing and deny obsolete write APIs server-side. Preserve audited historical records and settlement handling where required by the chosen policy.
6. **Acceptance and cutover.** Run isolated financial and cross-tenant tests, builds and browser acceptance. Produce migration dry-run evidence before any database apply. Enable a pilot operator only after complete booking-to-refund coverage.

## Migration and release safeguards

- No startup/page-load balance reset. Do not reuse `migrateStaticQrWalletFreshStart.ts`: it is intentionally Swiftline-specific.
- Migration targets an explicit operator tenant, verifies `kind: OPERATOR`, records before/after values and a permanent operator-specific completion marker, and preserves all financial documents. A repeat must never erase later deposits.
- Pause the selected operator's financial writers during the approved transition. Resolve or explicitly reconcile existing holds, uncertain bookings, pending payments and refunds. Old credit billing/overdue jobs and APIs must not continue writing new operator credit after cutover; Swiftline jobs keep their behavior.
- Retire the selected operator's test credit dues and advances with closing adjustments, before/after snapshots and the launch marker in one transaction. Close the legacy facility, void open test credit statements without changing their original amounts, and keep old invoices and allocations as history. Do not treat retired unpaid credit as a verified collection or a refundable payment. Do not transfer old advances to the new wallet, and do not repeat the reset after launch.
- Once real wallet money is accepted, disabling new submissions/spending is an incident control. Returning to old financial writers is not a safe rollback; preserve releases/refunds and use a reviewed recovery procedure.

## Required verification before release

- Staff and client: direct QR booking, wallet booking, split payment, reload/retry, stale price, insufficient funds and definite/uncertain failures.
- Top-ups: concurrent submissions, reused UTR across top-up/booking/amendment, repeated approval/rejection, bank confirmation, receiving-account changes and private receipts.
- Amendments: increase, no-price change, reduction, rejection after funding and concurrent review; no extra credit charge or duplicate refund.
- Cancellations: fee/no fee, wallet/external split, prior refunds, unverified funds, recoveries, payout review and retried approval.
- Roles: administrator, assigned operations, finance, business financial/booking-only members, tracking-only members, suspended accounts and read-only support.
- Isolation: operator A vs operator B vs Swiftline, including a shared user identity. Exercise list/detail/write/export/download/storage/review paths and notifications. Compare non-target tenant financial records before/after test activity.
- Swiftline regression: existing QR, wallet, provisional recovery, cash, booking, amendment, cancellation and historical launch/refund behavior remain unchanged. Operator actions do not call carriers or gateways.
- Responsive browser acceptance: mobile, desktop and wide screens; payment sheets, keyboard/focus, page search, history/document links and partial API failures.

## Local implementation status — 28 December 2026

The operator Credit page/API, navigation and borrowing controls have been removed. Business bookings and charge-changing amendments remain blocked until the operator-specific payment activation marker is present; staff individual cash bookings remain available. Payments access stays gated by that marker. The payment foundation, QR/wallet flow, verification, recovery, amendments, cancellation settlement and named-operator fresh-start tool remain in the local worktree. The migration has not been run against the connected test database or production, and no payment, booking or deployment was performed there.

Local evidence after credit retirement: backend TypeScript build passed; scoped frontend ESLint, isolated Next.js production build and standalone TypeScript check passed; the operator integration runner passed 2/2 suites; the full offline payment regression runner passed 194/194 tests; and mocked operator payment browser cases passed 14/14 across desktop and mobile. The PDF receipt tests confirm operator branding without the Swiftline mark. These checks ran against local fixtures and temporary databases; they do not verify live authentication, connected-database tenant isolation, branch QR storage, or production rollout.

Before activating an operator, run and review its read-only audit using the exact tenant ID and database. Resolve blockers, verify the actual unique indexes and backup, pause that operator's financial writers, obtain the approved change/run identifiers, and then apply the migration through the guarded CLI. After activation, perform the staff/client manual browser workflows in the test guide. Keep Swiftline tests and payment flows separate from operator acceptance.
