import mongoose from "mongoose";
import { Tenant } from "../models/tenant.model.js";
import { BusinessAccount } from "../models/businessAccount.model.js";
import { BusinessCreditAccount } from "../models/businessCreditAccount.model.js";
import { CreditBillingStatement } from "../models/creditBillingStatement.model.js";
import { CreditLedgerEntry } from "../models/creditLedgerEntry.model.js";
import { BalanceReservation } from "../models/balanceReservation.model.js";
import { PrepaidAccount } from "../models/prepaidAccount.model.js";
import { PrepaidTransaction } from "../models/prepaidTransaction.model.js";
import { WalletReservation } from "../models/walletReservation.model.js";
import { WalletTopUp } from "../models/walletTopUp.model.js";
import { ShipmentQrPayment } from "../models/shipmentQrPayment.model.js";
import { ShipmentAmendment } from "../models/shipmentAmendment.model.js";
import { ShipmentCancellation } from "../models/shipmentCancellation.model.js";
import { ShipmentDraft } from "../models/shipmentDraft.model.js";
import { AuditLog } from "../models/auditLog.model.js";
import { QrPaymentReference } from "../models/qrPaymentReference.model.js";
import { ShipmentFunding } from "../models/shipmentFunding.model.js";
import { WalletRecovery } from "../models/walletRecovery.model.js";
import { WalletRecoveryPayment } from "../models/walletRecoveryPayment.model.js";
import { ShipmentRefundPayout } from "../models/shipmentRefundPayout.model.js";
import { runWithTenantContext } from "../services/tenantScope.service.js";
import { operatorWalletPolicyKey } from "../services/operatorPaymentPolicy.service.js";

const auditAction = "OPERATOR_WALLET_FRESH_START_COMPLETED";

/** Read-only audit. Call with the exact operator, never an implicit/default tenant. */
export async function inspectOperatorWalletFreshStart(
  tenantId: mongoose.Types.ObjectId,
  session?: mongoose.ClientSession,
) {
  return runWithTenantContext({ tenantId, kind: "OPERATOR" }, async () => {
    const tenant = await Tenant.findOne({ _id: tenantId, kind: "OPERATOR" })
      .session(session ?? null)
      .lean()
      .exec();
    if (!tenant) throw new Error("The selected tenant is not an operator.");
    const scope = { tenantId };
    // The same routine runs inside apply's transaction: session reads must be sequential.
    const credits = await BusinessCreditAccount.find(scope)
      .session(session ?? null)
      .lean()
      .exec();
    const accounts = await BusinessAccount.find(scope)
      .select("_id accountKind")
      .session(session ?? null)
      .lean()
      .exec();
    const wallets = await PrepaidAccount.find(scope)
      .session(session ?? null)
      .lean()
      .exec();
    const outstandingWork = [
      await BalanceReservation.countDocuments({
        ...scope,
        status: { $in: ["ACTIVE", "CONSUMING", "REVIEW_REQUIRED"] },
      }).session(session ?? null),
      await WalletReservation.countDocuments({
        ...scope,
        status: "HELD",
      }).session(session ?? null),
      await WalletTopUp.countDocuments({
        ...scope,
        status: "SUBMITTED",
      }).session(session ?? null),
      await ShipmentQrPayment.countDocuments({
        ...scope,
        status: "SUBMITTED",
      }).session(session ?? null),
      await ShipmentAmendment.countDocuments({
        ...scope,
        $or: [
          { status: { $in: ["REQUESTED", "AWAITING_PAYMENT", "PAYMENT_SECURED"] } },
          { status: "APPROVED", appliedAt: null },
        ],
      }).session(session ?? null),
      await ShipmentCancellation.countDocuments({
        ...scope,
        status: { $nin: ["REJECTED", "COMPLETED"] },
      }).session(session ?? null),
      await ShipmentDraft.countDocuments({
        ...scope,
        bookingState: { $in: ["BOOKING", "REVIEW_REQUIRED"] },
      }).session(session ?? null),
      await WalletRecovery.countDocuments({
        ...scope,
        status: { $ne: "RESOLVED" },
      }).session(session ?? null),
      await ShipmentRefundPayout.countDocuments({
        ...scope,
        status: "PENDING_VERIFICATION",
      }).session(session ?? null),
    ];
    const completion = await AuditLog.exists({
      ...scope,
      action: auditAction,
    }).session(session ?? null);
    const blockers: string[] = [];
    if (completion && !tenant.operatorPayments)
      blockers.push(
        "The completion audit exists but the launch policy is missing. Restore the policy; do not reset again.",
      );
    if (tenant.operatorPayments && !completion)
      blockers.push(
        "The launch policy exists without its completion audit. Reconcile the launch metadata without resetting balances.",
      );
    if (
      tenant.operatorPayments &&
      (tenant.operatorPayments.policyKey !== operatorWalletPolicyKey ||
        !(tenant.operatorPayments.activatedAt instanceof Date) ||
        Number.isNaN(tenant.operatorPayments.activatedAt.getTime()))
    )
      blockers.push(
        "The operator launch policy is invalid. Reconcile it without resetting balances.",
      );
    const accountIds = new Set(accounts.map((account) => String(account._id)));
    if (
      wallets.some(
        (wallet) => !accountIds.has(String(wallet.businessAccountId)),
      )
    )
      blockers.push(
        "A wallet has missing or mismatched business-account ownership.",
      );
    const balanceFields = [
      "approvedCreditLimitMinor",
      "reservedCreditMinor",
      "unbilledCreditMinor",
      "invoicedOutstandingMinor",
      "customerAdvanceBalanceMinor",
      "reservedAdvanceMinor",
    ] as const;
    for (const credit of credits) {
      if (!accountIds.has(String(credit.businessAccountId)))
        blockers.push(
          `Credit account ${credit._id} has missing or mismatched ownership.`,
        );
      if (
        balanceFields.some(
          (field) => !Number.isSafeInteger(credit[field]) || credit[field] < 0,
        )
      )
        blockers.push(`Credit account ${credit._id} has invalid balances.`);
      if (credit.reservedCreditMinor || credit.reservedAdvanceMinor)
        blockers.push(`Credit account ${credit._id} has active reservations.`);
      if (
        !Number.isSafeInteger(
          credit.unbilledCreditMinor +
            credit.invoicedOutstandingMinor +
            credit.customerAdvanceBalanceMinor,
        )
      )
        blockers.push(
          `Credit account ${credit._id} has an invalid closing total.`,
        );
    }
    // Operators have not supported wallets before this launch. Unexpected funds
    // need reconciliation rather than being silently discarded as test data.
    if (
      !tenant.operatorPayments &&
      wallets.some(
        (wallet) =>
          wallet.cashBalanceMinor ||
          wallet.reservedBalanceMinor ||
          wallet.provisionalBalanceMinor,
      )
    ) {
      blockers.push(
        "Unexpected prelaunch operator wallet funds require reconciliation.",
      );
    }
    if (!tenant.operatorPayments && outstandingWork.some(Boolean))
      blockers.push(
        "Resolve pending bookings, reservations, payments, amendments and cancellations before launch.",
      );
    const indexes = await QrPaymentReference.collection
      .listIndexes()
      .toArray()
      .catch((error: { code?: number }) => {
        if (error.code === 26) return [];
        throw error;
      });
    if (
      !indexes.some(
        (index) =>
          index.unique &&
          !index.sparse &&
          !index.partialFilterExpression &&
          Object.keys(index.key).length === 2 &&
          index.key.tenantId === 1 &&
          index.key.normalizedReference === 1,
      )
    ) {
      blockers.push(
        "The tenant-scoped shared payment reference unique index is missing.",
      );
    }
    for (const model of [
      PrepaidAccount,
      PrepaidTransaction,
      WalletTopUp,
      WalletReservation,
      ShipmentFunding,
      WalletRecovery,
      WalletRecoveryPayment,
      ShipmentQrPayment,
      CreditLedgerEntry,
    ]) {
      const existing = await model.collection
        .listIndexes()
        .toArray()
        .catch((error: { code?: number }) => {
          if (error.code === 26) return [];
          throw error;
        });
      for (const [keys, options] of model.schema
        .indexes()
        .filter(([, options]) => options.unique)) {
        if (
          !existing.some(
            (index) =>
              index.unique &&
              JSON.stringify(index.key) === JSON.stringify(keys) &&
              Boolean(index.sparse) === Boolean(options.sparse) &&
              JSON.stringify(index.partialFilterExpression ?? null) ===
                JSON.stringify(options.partialFilterExpression ?? null),
          )
        ) {
          blockers.push(
            `Required unique financial index missing: ${model.collection.name}/${options.name ?? JSON.stringify(keys)}.`,
          );
        }
      }
    }
    if (
      !tenant.operatorPayments &&
      Buffer.byteLength(JSON.stringify({ credits, wallets }), "utf8") >
      8 * 1024 * 1024
    )
      blockers.push(
        "The audit snapshot is too large for one launch transaction. Review a bounded migration before applying.",
      );
    return { tenant, credits, accounts, wallets, blockers, outstandingWork };
  });
}

/** Explicit one-time transition; never invoked by startup or an HTTP request. */
export async function applyOperatorWalletFreshStart(input: {
  tenantId: mongoose.Types.ObjectId;
  actorId: mongoose.Types.ObjectId;
  writersPaused: true;
  testBalancesConfirmed: true;
  changeId: string;
  backupReference: string;
}) {
  if (
    input.writersPaused !== true ||
    input.testBalancesConfirmed !== true ||
    !input.changeId.trim() ||
    !input.backupReference.trim()
  ) {
    throw new Error(
      "Confirm paused operator writers, test balances, change ID and backup reference.",
    );
  }
  return runWithTenantContext(
    { tenantId: input.tenantId, kind: "OPERATOR" },
    async () => {
      const session = await mongoose.startSession();
      try {
        return await session.withTransaction(async () => {
          const audit = await inspectOperatorWalletFreshStart(
            input.tenantId,
            session,
          );
          if (audit.tenant.operatorPayments) {
            if (
              audit.blockers.length ||
              audit.tenant.operatorPayments.policyKey !== operatorWalletPolicyKey ||
              !(await AuditLog.exists({ tenantId: input.tenantId, action: auditAction }).session(session))
            ) {
              throw new Error(
                "The operator launch metadata is inconsistent. Reconcile it without resetting balances.",
              );
            }
            return {
              reused: true,
              activatedAt: audit.tenant.operatorPayments.activatedAt,
            };
          }
          if (audit.blockers.length) throw new Error(audit.blockers.join(" "));
          const activatedAt = new Date();
          const scope = { tenantId: input.tenantId };
          for (const account of audit.accounts.filter(
            (row) => row.accountKind !== "INDIVIDUAL_SENTINEL",
          )) {
            await PrepaidAccount.updateOne(
              { ...scope, businessAccountId: account._id },
              {
                $set: {
                  cashBalanceMinor: 0,
                  reservedBalanceMinor: 0,
                  provisionalBalanceMinor: 0,
                  reservedProvisionalBalanceMinor: 0,
                  walletPolicyVersion: 1,
                  walletStartedAt: activatedAt,
                },
                $setOnInsert: {
                  tenantId: input.tenantId,
                  businessAccountId: account._id,
                  currency: "INR",
                  status: "ACTIVE",
                },
                $inc: { version: 1 },
              },
              { upsert: true, runValidators: true, session },
            );
          }
          for (const credit of audit.credits) {
            await CreditLedgerEntry.create(
              [
                {
                  ...scope,
                  businessAccountId: credit.businessAccountId,
                  creditAccountId: credit._id,
                  type: "CREDIT_CLOSED",
                  reference: `OPERATOR-WALLET-LAUNCH:${credit._id}`,
                  description:
                    "Test credit and advance balances retired for a zero-opening operator wallet; no payment received.",
                  amountMinor:
                    credit.unbilledCreditMinor +
                    credit.invoicedOutstandingMinor +
                    credit.customerAdvanceBalanceMinor,
                  currency: "INR",
                  availableCreditAfterMinor: 0,
                  availableAdvanceAfterMinor: 0,
                  idempotencyKey: `${operatorWalletPolicyKey}:CLOSE:${credit._id}`,
                  createdBy: input.actorId,
                  metadata: {
                    before: credit,
                    changeId: input.changeId,
                    backupReference: input.backupReference,
                  },
                },
              ],
              { session },
            );
            const closed = await BusinessCreditAccount.updateOne(
              { ...scope, _id: credit._id, version: credit.version },
              {
                $set: {
                  status: "CLOSED",
                  approvedCreditLimitMinor: 0,
                  reservedCreditMinor: 0,
                  unbilledCreditMinor: 0,
                  invoicedOutstandingMinor: 0,
                  customerAdvanceBalanceMinor: 0,
                  reservedAdvanceMinor: 0,
                },
                $inc: { version: 1 },
              },
              { session, runValidators: true },
            );
            if (closed.modifiedCount !== 1)
              throw new Error(
                "The credit account changed during launch. Keep writers paused and inspect it.",
              );
          }
          const statements = await CreditBillingStatement.find({
            ...scope,
            status: { $in: ["ISSUED", "PARTIALLY_PAID", "OVERDUE"] },
          })
            .session(session)
            .lean()
            .exec();
          await CreditBillingStatement.updateMany(
            { ...scope, _id: { $in: statements.map((row) => row._id) } },
            { $set: { status: "VOID" } },
            { session, runValidators: true },
          );
          const updated = await Tenant.updateOne(
            {
              _id: input.tenantId,
              kind: "OPERATOR",
              operatorPayments: { $exists: false },
            },
            {
              $set: {
                operatorPayments: {
                  policyKey: operatorWalletPolicyKey,
                  activatedAt,
                  topUpsEnabled: true,
                  spendingEnabled: true,
                },
              },
            },
            { session, runValidators: true },
          );
          if (updated.modifiedCount !== 1)
            throw new Error(
              "The operator launch changed concurrently. Refresh its status.",
            );
          await AuditLog.create(
            [
              {
                ...scope,
                action: auditAction,
                entityType: "TENANT",
                entityId: input.tenantId,
                performedBy: input.actorId,
                metadata: {
                  policyKey: operatorWalletPolicyKey,
                  activatedAt,
                  changeId: input.changeId,
                  backupReference: input.backupReference,
                  priorCreditAccounts: audit.credits,
                  priorWallets: audit.wallets,
                  voidedStatements: statements,
                  walletCount: audit.accounts.filter(
                    (row) => row.accountKind !== "INDIVIDUAL_SENTINEL",
                  ).length,
                },
              },
            ],
            { session },
          );
          return { reused: false, activatedAt };
        });
      } finally {
        await session.endSession();
      }
    },
  );
}
