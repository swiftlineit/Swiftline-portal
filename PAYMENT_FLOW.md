# Payment Flow Reference

This document describes the portal's active shipment payment paths. Money is stored in integer INR paise. Provider confirmation and ledger events are idempotent and auditable.

## Wallet/top-up removal

Wallet balance, wallet top-up, wallet reservation, and wallet ledger APIs and UI are removed from active workflows. Standalone cash receipts remain a separate staff-only Operations feature and do not fund bookings. Legacy values such as `BUSINESS_WALLET` and `CREDITED_TO_WALLET` remain only to read and display historical records and to support reviewed migration/audit scripts. They are not active funding sources.

A legacy wallet-funded shipment can still be cancelled, but its refund must be recorded as an offline payout before approval. It is stored as `MANUAL_REFUNDED`; no wallet is credited.

## Booking payment rules

| Booking type | Accepted funding | Shipment creation gate |
| --- | --- | --- |
| Client DPD booking | Static QR payment reference | Shipment is created with payment pending verification |
| Staff DPD booking | Static QR payment reference or finalized physical-cash receipt | QR reference verified or cash receipt finalized before booking |
| Individual/public booking | Static QR payment reference | Shipment is created with payment pending verification |
| Operator workspace | Existing operator credit/counter flow | Unchanged and isolated from Swiftline wallet removal |

Client and staff requests cannot supply a trusted amount, payment status, or wallet balance. The server recalculates the current charge and checks the payment intent or finalized receipt, account, branch, price, and shipment before creating the carrier booking.

If a carrier response is uncertain after funds are secured, booking stays in review and funds are not silently released or charged again.

## Historical Razorpay records

Legacy Razorpay models, enums, provider/webhook plumbing, and settled historical records are retained for audit/read access. New client, staff, and public shipment bookings/amendments/cancellations do not initiate Razorpay flows. Operator payment flows are unchanged.

## Static QR payments

Customers submit the exact amount and UTR/reference after paying to the configured static QR account. Submission creates an auditable payment attempt and a branch-scoped staff notification; it does not mark the shipment or amendment paid. Operations verifies the UTR and exact amount in **QR Payment Verification**. Rejected references remain in history and can be corrected with a new attempt.

## Staff shipment cash receipts

1. A business shipment is priced and its full amount is checked against the staff-recorded receipt.
2. Admin or operations staff save receipt details and a cash custody reference.
3. The portal issues the shipment-linked receipt with receipt number, date, amount, booking details, and recorder identity.
4. Finalizing the booking allocates the full receipt to shipment funding before booking.
5. The business client receives the receipt in Document Centre and by email; staff receive the operational copy.

A saved draft does not authorize booking. Standalone receipts are separate staff records and do not affect a booking balance or payments ledger.

## Amendments

- An increase must be paid by static QR (or a staff-finalized physical-cash receipt) before staff approval. QR UTR submission enters the QR verification queue; the amendment remains unapplied until staff verifies the exact amount.
- Amendment QR/cash approval secures only the amendment; it does not update booking funding, shipment charge, or the original invoice.
- A reduction/rejection requiring a refund waits for a recorded offline payout to be verified in **Refund Verification** before the amendment is applied/rejected.
- Pending amendments block cancellation settlement.

## Offline payment migration

The offline-payment index/backfill audit is read-only. Run `npm run audit:offline-payment-indexes -- --database <database-name>` from `backend/` to check for legacy QR attempt indexes. If one is reported, verify the connection targets the intended non-production database and take the normal backup before applying `npm run migrate:offline-payment-indexes -- --database <database-name>`. Apply mode is restricted to non-production environments until it is wired into the separately authorized production migration procedure. Do not apply it to production using application credentials.

## Cancellations

Cancellation approval checks the active invoice, shipment status, carrier confirmation, pending amendments, and refund amount before financial changes.

- QR-paid and cash-receipt shipments require staff to record an offline refund payout and have it verified before financial closure.
- Refund payout methods are cash, UPI, bank transfer, card, and cheque. Non-cash payouts require a reference; actor and timestamp audit fields are retained.
- Legacy wallet-funded shipments require an offline payout record and are stored as `MANUAL_REFUNDED`, never as a wallet credit.
- If the reviewed fee leaves no refundable amount, no payout is required.

## Client and staff ledgers

- Client: `GET /api/v1/client/account-ledger`.
- Staff: `GET /api/v1/business-accounts/:businessAccountId/payments-ledger` and `/export`.

The ledger includes verified Razorpay booking/amendment payments, shipment cash receipts, and recorded cash refunds. It excludes wallet rows, public payments, individual sentinel/counter payments, and historical standalone receipts. Client access requires an active financial membership; staff access requires role and assigned-branch checks.

## Legacy credit and operator tenants

Swiftline prepaid booking does not consult old credit balances or statements. Historical credit pages and booking-waiver code are removed. Operator credit, counter payments, billing jobs, and portal workspaces are unchanged and remain isolated.

## Verification and release limits

- Use integer paise for all payment, invoice, refund, and ledger amounts.
- Never test against production MongoDB, live Razorpay, or live carrier credentials.
- Integration tests use an explicitly configured test database.
- A successful local build or test suite does not prove provider configuration, email delivery, carrier behavior, or deployment readiness.

See `WALLET_REMOVAL_FINAL_REPORT.md` for verification evidence, `WALLET_REMOVAL_MANUAL_TEST_GUIDE.md` for the prepaid release checks, and `docs/amendment-cancellation-manual-test-guide.md` for manual amendment/cancellation acceptance steps.
