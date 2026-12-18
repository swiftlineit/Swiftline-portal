# Business wallet funded by verified QR payments

## Workflow

- Business financial members open **Payments → Add wallet funds**, use their assigned branch's QR and submit the amount and UTR. New submissions make provisional funds available immediately while staff verification remains pending.
- Admin or operations open **Payments → QR verification → Wallet top-ups**. They check the actual bank entry, receiving account, amount and UTR before approval. Rejection requires a reason. Operations are restricted to their assigned branches.
- New top-ups add provisional funds immediately. Approval verifies those funds without adding them again; requests created under the older approval-first policy keep that policy. Approval records the reviewer and audit event, and an authenticated acknowledgement becomes available in top-up history and the account ledger.
- Rejecting a top-up reverses its unused provisional funds and creates payment recoveries only for shipments that spent those funds. Affected shipments are held and wallet spending is locked. Staff explicitly settles each recovery using verified, unreserved wallet funds or a confirmed offline payment; approving another top-up does not settle recoveries automatically.
- Mixed bookings reserve the wallet contribution and accept a QR submission for the remainder. Pending payments allow the agreed immediate shipment progress. Rejection of the QR portion holds the shipment for that portion only, preserving the wallet contribution.
- Business bookings can choose the wallet alongside existing direct QR and staff cash. A wallet payment holds the full server-calculated charge, debits it on completed booking, and releases it on a definite failure. An uncertain carrier outcome retains the hold for investigation; do not manually release it without checking the carrier booking.
- Positive business amendments can hold wallet funds until approval. Approval spends the hold; rejection releases it. Individual/public customers retain their existing per-shipment payment flow.
- Approved reductions and cancellations return the wallet-funded contribution to the same business wallet. They cannot refund more than the completed wallet payments less earlier wallet refunds. Any external portion retains the existing payout-verification workflow.
- For mixed payments, refunds exhaust the remaining wallet-funded contribution first, then the external portion. Cancellation fees reduce the total refundable amount before this split. Staff must see and verify only the external payout amount.
- Account ledgers offer **All transactions** and **Wallet activity**, show available balance after wallet events, shipment links and supporting invoices/acknowledgements. Holds and releases are marked as holds/releases, not extra collections.

## Financial safeguards

- All amounts are integer paise. Wallet total, holds and the immutable event commit in a MongoDB transaction. Conditional balance/version updates and transaction retries protect concurrent spending.
- Unique request keys and a unique shared UTR registry prevent repeated approval or use of one transfer for both a shipment and a wallet.
- Approvals must be based on the receiving bank statement. A customer-entered UTR or screenshot is not confirmation that funds arrived.
- Rejected references may be resubmitted for correction; references attached to approved payments stay claimed.
- Historical wallets are not silently activated by changing flags. The approved fresh-start cutover below explicitly retires their funds, starts business wallets at zero, and preserves financial evidence. No payments, invoices, shipments or credit records are deleted.
- Wallets apply only to Swiftline business accounts. Operator wallets, customer withdrawals, cash top-ups, automatic bank reconciliation and transfers between business accounts are outside this change.

## Enablement and deployment review

### Approved fresh-start cutover

`migrateStaticQrWalletFreshStart.ts` is a separate one-time operation from the older prepaid reset. It does not run at startup, during a build, or when a page loads.

In one MongoDB transaction it:

- Starts every Swiftline business wallet at zero, creating missing wallets and activating wallet policy version 1. Individual/public sentinel accounts and operator tenants are excluded. Business-account and wallet suspensions remain enforced.
- Legacy credit records whose business account was deleted are counted separately and preserved unchanged. They cannot create a wallet or fund a current account. A parent belonging to another tenant remains a blocking ownership error.
- Writes closing adjustments for old wallet funds and before/after audit snapshots, closes legacy credit account balances, and marks `ISSUED`, `PARTIALLY_PAID` and `OVERDUE` statements `VOID`. Original statement amounts and allocations stay intact; no invoice is marked paid.
- Records the permanent launch boundary in `walletcutovers`. The boundary, snapshots and adjustments commit together. Retrying never zeroes deposits made after launch; a missing marker with a completion audit blocks another reset.
- New top-ups, reservation attempts and wallet events carry the explicit `walletLaunchKey`. Current-wallet history, reconciliation and refund limits use this key, including when a released reservation is reused after launch. A creation timestamp alone cannot make old funds spendable or exclude a new reservation attempt.

The full account ledger retains old shipment payments, verified legacy invoice payment allocations, invoices, receipts and refunds. Old top-ups and reset adjustments do not seed or appear in the new wallet activity. Old top-up approvals cannot be replayed into the new wallet.

New refunds of eligible historical bookings use outgoing UPI/bank payouts and the existing Refunds verification queue, without adding the old contribution to the new wallet. Wallet contributions made after launch still return to that wallet. Unpaid retired credit allocations cannot fund a cash refund; partially paid historical invoices require reconciliation. An existing gateway refund with a known reference may be checked and completed, but the historical path never starts another gateway refund. A refund without a known outcome blocks a replacement payout.

An open amendment with an already verified refund may remain open only when the complete reduction matches its verified external payout by tenant, business, shipment, amendment and amount. The cutover does not apply/reject the amendment or repeat its payout. Missing or partial verification remains blocking.

Preflight blocks on missing/mismatched ownership, invalid balances, missing unique financial indexes, unclaimed active QR references, held reservations, secured wallet amendments, unreviewed wallet top-ups and unfinished manual refund reviews. In-flight external gateway refunds are reported and preserved separately; they cannot credit the new wallet or authorize another payout.

#### Execution for review

1. Commit/review the release and take a verified backup/PITR reference. Deploy all new payment writers with wallet top-ups and spending disabled. Pause old/new booking, payment, webhook and scheduled writers; avoid mixed application versions.
2. Complete reviewed additive index/reference preparation first. The fresh-start script does not create indexes or repair ownership. Keep `WALLET_TOPUPS_ENABLED=false` and `WALLET_SPENDING_ENABLED=false` for application instances and the migration process.
3. From `backend`, run a **read-only** preflight. For a local loopback database: `npm run audit:wallet-fresh-start -- --database YOUR_DATABASE`. For production, with `NODE_ENV=production`, use separate `TENANT_AUDIT_MONGODB_URI`, `TENANT_MIGRATION_MONGODB_URI` and the established `TENANT_MIGRATION_ALLOWED_CLUSTER_HOST` allowlist:

   ```sh
   node dist/scripts/migrateStaticQrWalletFreshStart.js --database swiftline --cluster-host YOUR_APPROVED_ATLAS_HOST
   ```

4. Resolve every blocker, review the account count and funds being retired, and inspect external refund warnings. Do not manually change payment/refund statuses or the wallet policy version to clear a warning.
5. Only for the separately approved execution window, apply from a clean checkout matching the reviewed SHA. Replace the metadata placeholders with the real change, backup, commit and unique run references:

   ```sh
   node dist/scripts/migrateStaticQrWalletFreshStart.js --apply --writers-paused --database swiftline --cluster-host YOUR_APPROVED_ATLAS_HOST --change-id YOUR_CHANGE_ID --backup-ref YOUR_BACKUP_REFERENCE --run-id wallet-launch-01 --artifact-sha YOUR_REVIEWED_SHA --confirm "APPLY SWIFTLINE TENANT MIGRATION swiftline" --log-file /var/log/swiftline/wallet-launch-01.jsonl
   ```

   Production requires distinct audit/migration database users, an exact allowlisted cluster/database match, manual execution outside CI, and an exclusive audit-log file outside the repository. Non-production CLI apply is restricted to loopback; it still requires `--writers-paused --change-id ... --backup-ref ... --run-id ...`. No Atlas apply is performed by development tests.
6. While writers remain paused, confirm business wallet total/held funds are zero, the launch marker exists, pending statements are void, and shipment/invoice/receipt counts are unchanged. Run the admin reconciliation endpoint below. Then enable the reference registry, top-ups and spending and resume only the new application version.
7. In the browser, check a former historical account: no opening-review warning, zero available/total/held balance, empty new top-up history, and old booking payments under All transactions. Verify one new top-up, wallet booking, amendment and cancellation using an internal/no-carrier-label test shipment. A historical refund must leave new wallet funds unchanged except for any genuinely new wallet contributions.

A failure before commit rolls back all financial changes. Once launch succeeds and new funds are accepted, never change the policy key, delete the marker, restore prelaunch balances, or roll back to old financial writers. Stop new activity and use the recorded audit/backup evidence for a reviewed recovery instead.

The following backend flags default to `false`:

```
WALLET_REFERENCE_REGISTRY_READY=false
WALLET_TOPUPS_ENABLED=false
WALLET_SPENDING_ENABLED=false
WALLET_MAX_TOPUP_MINOR=50000000
```

`WALLET_MAX_TOPUP_MINOR` is the maximum per request, in paise. Confirm the business limit before enabling submissions.

1. Back up the database and verify a restore procedure. Deploy with all wallet flags off.
2. Audit wallet ownership, old balances, active QR references and existing unique indexes. Do not zero old wallets or mark old payments paid to make the new wallet work.
3. For a local development database, run the following from `backend`, with its connection configured separately:

   ```powershell
   npx tsx src/scripts/prepareStaticQrWallet.ts --database=<expected-database>
   # Only after pausing all payment/QR writers and reviewing a clean audit:
   npx tsx src/scripts/prepareStaticQrWallet.ts --database=<expected-database> --apply --writers-paused
   ```

   Default mode is read-only. CLI apply is restricted to a loopback development database, even if `NODE_ENV` is accidentally misconfigured. Apply creates additive indexes and seeds shared reference claims; it changes no financial records. Staging/production application of the exported preparation routine requires a separately reviewed operational change; this implementation does not authorize or run it. Submission also verifies the actual shared UTR unique index, so the readiness flag alone cannot bypass this protection.
4. During production preparation, pause all old and new QR/payment writers, scheduled jobs and older application instances. Build the unique indexes and backfill active shipment/wallet reference claims under the reviewed change. Resolve conflicts before resuming any writers. All serving instances must run the new code with `WALLET_REFERENCE_REGISTRY_READY=true`; do not mix old writers with wallet-enabled instances.
5. Confirm branch QR accounts/images and staff branch assignments. For the approved zero opening, complete the fresh-start cutover above before enabling top-ups and spending in a controlled rollout. Opening-review warnings clear after the transaction is applied, not after an environment flag changes.
6. Check an account's read-only reconciliation endpoint as an authorized admin:

   `GET /api/v1/wallet/accounts/:businessAccountId/reconciliation`

   It compares total cash movement and active holds with current balances. Investigate mismatches and stale holds; it does not repair them.
7. On an incident, pause new top-ups/spending with their flags. Keep the reference registry enabled while reviewing existing requests and completing refunds/releases. Do not roll back to writers that ignore the shared reference registry after accepting wallet transfers.

No production database changes, migration, deployment, carrier booking or bank payment are performed by the local test commands below.

## Verification commands

From `backend`:

```
npm run test:wallet:offline
npm run test:prepaid:offline
npm run build
```

The offline runner creates and removes its own temporary local MongoDB replica set. It does not read the application's database credentials and blocks external HTTP/provider access. MongoDB Server must be installed locally or supplied through `PREPAID_TEST_MONGOD_PATH`.

From `frontend`:

```
npx tsc --noEmit
npx playwright test e2e/prepaid-payments.spec.ts
```

Browser tests use mocked API responses and an isolated Next build directory; they do not prove bank receipt or email delivery.

## Manual browser acceptance

Wallet approvals now share **Payments → Payment verification** with QR payments and refunds. Select **Wallet top-ups** (or open `/dashboard/payments/qr-verification?queue=wallet`). The old `/dashboard/payments/wallet-topups` bookmark redirects here.

For verification, select individual pending rows or the header checkbox. **Verify selected** lists every UTR, collection account and amount; approval stays disabled until bank receipt is confirmed. **Reject selected** requires a reason. Each request commits independently through the existing authorized transaction. Successful rows are not retried after a partial failure; failed pending rows stay selected. Changing the status tab or page clears the selection. Approved/rejected rows cannot be selected.

### Opening balance review

An active account, configured branch QR and enabled environment flags do not approve an existing wallet's opening balance. Wallets with historical movements or nonzero funds remain blocked until an explicit opening reconciliation. The screen shows the previous recorded balance separately; it is not spendable money under the new policy.

For a management-approved zero opening, first reconcile the old ledger against its balance and check active reservations, unfinished funding, secured amendments and pending refunds. Resolve uncertain payments through their existing verification workflow. Then, during a separately reviewed transition with payment writers paused, record the approved adjustment and before/after audit atomically with policy activation. Preserve all historical transactions, shipments, invoices and receipts. Never set `walletPolicyVersion` alone, delete transaction history, or change a refund status to make the warning disappear. Refreshing the page or changing environment flags does not complete this transition.

1. Use a test business account and a branch with a configured QR. Open client Payments. Check total, held and available values; available must equal total minus held.
2. Submit a new test top-up. Check pending history and the immediately increased available funds. Reload and retry the same request: no duplicate credit. Existing approval-first requests must remain unavailable until approval.
3. As operations in another branch, confirm the top-up is unavailable. As finance/client, confirm approval is forbidden.
4. As assigned operations/admin, reject an unspent request with a reason. Check that its provisional funds are removed. Submit another request and verify the bank transfer before approval. Approve once, refresh/retry, and check that the balance is not credited twice and an acknowledgement is available. For a spent rejected request, check the affected shipment hold and explicit wallet/offline recovery; new top-up approval must not automatically spend funds on that recovery.
5. Try the same UTR on a direct QR shipment and another top-up. Both must be rejected while the original is submitted/approved.
6. Select **Business wallet** under **Payment method**, then use **Book without DPD label**. The same booking actions serve QR, wallet and staff cash; payment methods do not add separate booking buttons. Check exactly one debit, completed funding, paid invoice and linked ledger document. Do not use a live carrier-label action during this test.
7. Test insufficient funds and simultaneous bookings in two tabs. The wallet must not become negative. Direct QR and staff cash must remain usable through their existing workflow.
8. Request a business amendment increase. Hold funds; confirm available falls while total is unchanged. Reject and check release once. Repeat and approve; check one debit and no remaining hold. Test an insufficient-wallet increase and the existing QR alternative.
9. Approve a reduction. Confirm only the difference returns. Test a mixed QR-base/wallet-amendment shipment and a wallet-base/QR-amendment shipment; verify the external remainder through the existing payout queue.
10. Cancel a wallet shipment with a zero fee, then one with an editable fee. Check the net wallet refund and retry without double credit. For mixed payments, verify the external payout before financial closure.
11. Compare client/staff All transactions and Wallet activity. Check pagination, available-after amounts, shipment links and document access. A second account/client must not access the first account's balances or acknowledgement URLs.
12. Check notifications, receiving inboxes and the email queue separately. A passing transaction test is not proof of actual email delivery.

## Fresh-start verification — 17 December 2026

- Full isolated backend regression suite: **182 passed**. Final focused wallet/cutover rerun: **46 passed**. Both use disposable localhost replica sets with external services blocked; neither touches the configured Atlas database.
- Coverage includes rollback after an injected failure, concurrent and repeated cutovers, preserving later deposits and wallet suspension, operator isolation, pending-finance blockers, required unique indexes, UTR ownership, lost/corrupt launch metadata, reused prelaunch reservations, historical UPI/bank refunds, existing gateway-refund reconciliation, and current wallet booking/amendment/cancellation behavior.
- Browser payments suite: **28 desktop/mobile cases passed across the full run and a targeted rerun**. The first desktop case exceeded the initial development-load timeout; it passed with a longer test timeout. APIs were mocked. The fresh-start client/staff cases verify zero balances, enabled top-up entry and historical invoice payments kept outside Wallet activity.
- Backend TypeScript build, frontend TypeScript checking, scoped frontend ESLint and diff whitespace checking passed. These checks do not prove bank receipt, live email delivery or deployment behavior.
- Cutover is a manual database operation. Environment flags alone do not retire historical funds. The connected test-database execution below does not activate any other environment.

## Connected test-database execution — 17 December 2026

Applied after the user explicitly confirmed that the configured Atlas database was a test database. The operation was restricted to the reviewed `r8psos8.mongodb.net` replica set, database `swiftline`, and the existing Swiftline tenant. Production was not accessed.

- Paused the local API and saved a BSON-type-preserving EJSON backup of 26 collections (12,306 documents). Every backup file was read back, parsed and checked against its SHA-256 checksum. Backup, manifest, execution log and one-use reviewed operation are stored outside Git in `C:\Users\ritus\.codex\backups\swiftline-wallet-test-20261217-a7f2d9`, accessible to the current Windows user only.
- Backfilled four missing tenant tags only after checking their authoritative business-account parent, with before/after audit snapshots. Registered 28 existing active QR references without changing their payment status or amount.
- The preflight then had no blockers. The atomic cutover activated 10 business wallets at zero, retired the previous ₹4,374 wallet balance, closed seven linked legacy credit accounts and voided four pending statements.
- Preserved three legacy credit records whose business accounts had been deleted; they cannot fund a current wallet. Preserved the open amendment with its already verified full external refund and the existing pending gateway refund. Neither was approved, rejected, paid or refunded by this operation.
- Verified all 20 protected collections were byte-for-byte unchanged, including shipments, invoices, receipts, original payments and amendment/refund records. Non-Swiftline financial data and deleted-account credit evidence were unchanged. A repeat cutover was verified to make no financial changes.
- Read the application wallet summary for all 10 accounts: zero total, zero held and no opening review. SWIFTLINE is active with top-ups and spending enabled. Restored the local API and confirmed `/api/v1/health` returns HTTP 200.
- The focused wallet/cutover suite passed **49 tests**, including the deleted-account and already-verified external-refund cases; the backend TypeScript build passed.

## Local verification record — 12 December 2026

- Full isolated backend regression suite: **130 passed**.
- Final focused wallet run: **15 passed**, including the real amendment secure/reject handlers, paid booking invoice and ledger links, concurrency, idempotency, refund caps and missing-index protection.
- Browser payment tests: all **14 desktop/mobile cases passed** across the full run and targeted reruns after updating obsolete wallet-hidden expectations and a test currency assertion. APIs were mocked; no bank or carrier calls were made.
- Backend TypeScript build, frontend TypeScript check, isolated Next.js production build, scoped frontend ESLint and `git diff --check` passed.
- No configured Atlas database, production service, .env/.env.local file or live carrier booking was changed. Real bank receipt and email delivery remain manual acceptance checks.
