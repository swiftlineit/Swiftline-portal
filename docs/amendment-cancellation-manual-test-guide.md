# Amendment and Cancellation Manual Test Guide

Use a staging environment or a local test database with test accounts. Do not use production shipments, real customer UTRs, or live refunds for this test. Never mark a payment or refund verified unless the matching bank/cash evidence is actually available.

## Test setup

1. Sign in as staff with Operations access and note the branch assigned to the test shipment.
2. In **Dashboard → Branches → [test branch] → Payment QR**, configure an active static QR account. For visual testing, upload the branch's approved test QR image.
3. Use a client account assigned to that branch and a shipment with a valid invoice and no other pending amendment/cancellation.
4. Open the client shipment in a second browser session. Keep the staff session available for the verification queues.
5. To test staff-recorded cash, also use a staff account with shipment/cash-receipt permissions. Cash receipt is for physical cash only, not UPI or bank transfers.

## 1. Amendment increase: do not send an empty payment for review

1. In the client session, open a shipment and select **Request Amendment**.
2. Change a billable detail (for example parcel weight) so the preview shows a positive charge difference. Select **Check Charges**, then **Submit and Pay**.
3. Confirm the static QR dialog opens with the exact amendment amount.
4. Do **not** enter a UTR. Close the dialog.
5. Expected: the page says payment has not been submitted and is still required. There is no “payment secured” or “request waiting for staff review” success message.
6. In the staff session, open **Dashboard → Amendments** and filter to **Awaiting Payment**. The amendment may appear for status visibility, but it is not reviewable: approve and reject actions are unavailable. It is not in **QR Payment Verification**, and no payment-submitted notification exists yet.
7. Reopen the client shipment. The saved amendment and due amount should still be available. Select **Retry Payment** to reopen the QR dialog.

## 2. Amendment QR reference: queue, verify, then approve

1. In the QR dialog, use a test bank transfer/UPI payment whose reference can be verified in the staging bank account. Enter the exact paid amount and UTR, then submit.
2. Expected on the client page: the amendment says **payment reference submitted / awaiting staff verification**. It must not say payment secured.
3. In the staff session, open **Dashboard → Payments → QR Payment Verification** and select **Awaiting review**. Amendment and booking submissions use this same queue and table; there is no separate amendment verification page.
4. Confirm the row's **Payment type** is **Amendment payment** and it shows the shipment, UTR, and exact expected amount. Use **Review amendment** in that row to open the existing Amendments review entry. A staff notification should link to the QR verification queue.
5. Verify the UTR and amount against the permitted test evidence. Approve the QR payment.
6. Expected: the amendment becomes **Payment Secured** and becomes eligible for amendment approval. The staff reviewer can now approve or reject it.
7. Approve it from **Dashboard → Amendments**. Expected: requested details apply, the shipment invoice/charge reflects the approved amendment, and the amendment is marked approved/applied.

### Reject and retry an amendment QR reference

1. Repeat the amendment-increase steps with a different test shipment.
2. Submit an invalid test UTR, then reject it in **QR Payment Verification** with a clear reason.
3. Expected: the amendment remains unapplied and returns to a state that permits a corrected payment reference. The rejected attempt stays in history.
4. Submit a corrected UTR. Verify the new attempt and confirm only the verified payment enables staff approval.
5. Check that the same UTR cannot be used for a second payment target.

## 3. Staff cash receipt for an amendment

1. As staff, open an eligible amendment that increases the charge.
2. Record a payment only when physical cash was received. Select the **Cash Receipt** option, enter the exact amount, receipt date, customer and cash-custody reference, then finalize the receipt.
3. Expected: a finalized receipt is linked to the amendment; shipment booking funding, shipment charge, and the original invoice remain unchanged at this step.
4. Confirm the amendment is eligible for staff approval only after its cash receipt is finalized. Confirm no UTR payment appears in the QR queue.
5. Approve the amendment and verify the resulting invoice/charge update.
6. Repeat with an individual-customer shipment to ensure the staff cash flow is not restricted to business customers.

## 4. Amendment reduction: refund verification gates changes

1. Use a shipment where an amendment preview produces a negative charge difference.
2. Submit the amendment (the request is saved but the reduction is not applied) and open **Dashboard → Amendments** as staff.
3. Open **Review**. For both business and individual shipments, the modal shows the exact refund due. Record the refund method and, for non-cash methods, the bank/UPI/card/cheque reference. Only record a payout that has actually been sent.
4. Select **Record Refund Before Approval** or **Record Refund Before Rejection**. Expected: the amendment remains unapplied and shows refund verification pending.
5. Open **Dashboard → Payments → QR Payment Verification → Refunds**. Verify the payout details and confirm it. Both actor and timestamp details should be retained.
6. Refresh **Dashboard → Amendments**, reopen the request, then approve or reject it. Expected: only then is the reduction applied or the amendment rejected. Financial values must not change before payout verification.
7. Repeat by rejecting a payout. Expected: no amendment financial closure; staff can record a corrected payout and resubmit it for verification.

## 5. Cancellation: operational event before financial closure

1. Request cancellation from the client shipment page (or initiate it from staff review).
2. In staff cancellation review, confirm carrier cancellation and calculate the refund. Record an offline payout for a cash/QR-funded shipment when a refund is due.
3. Expected before payout verification: operational cancellation event may exist, but status is **Awaiting Refund Verification**. Do not issue the final credit note/refund invoice or close the shipment's financial records yet.
4. Open **Dashboard → Payments → QR Payment Verification → Refunds**. Verify or reject the payout.
5. On verification, expected: cancellation financial completion resumes, final documents are generated as applicable, and the operational event is not duplicated. On rejection, financial closure remains pending until a corrected payout is verified.
6. Repeat using a zero-refund cancellation (fee equals the refundable amount). Expected: no payout verification is needed.

## 6. Regression and safety checks

- Booking QR still creates a pending-verification shipment and appears in the same QR queue after its UTR is submitted.
- Amendment QR approval must not alter booking `ShipmentFunding`, `ShipmentCharge`, or the original invoice before the amendment is approved.
- A QR modal opened and then closed without UTR submission must not create a QR payment row, staff notification, or approval-ready status.
- Cash receipt records must represent physical cash only. UPI/bank/card/cheque payments use QR submission or payout records, not a cash receipt.
- Branch-scoped staff must only see and review payments/refunds for assigned branches.
- Historical Razorpay records remain readable; no new Razorpay shipment or amendment payment should be initiated.

## Expected test outcome

An amendment price increase follows **Awaiting Payment → UTR Submitted / Pending Verification → Payment Secured → Staff Review → Applied or Rejected**. A cancellation or amendment reduction follows **Payout Recorded / Pending Verification → Verified → Financial Completion**. Closing a QR dialog without submitting a UTR never advances either flow.
