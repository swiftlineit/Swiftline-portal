import { ObjectId, type ClientSession, type Db, type Document } from "mongodb";
import { SYSTEM_ACTOR_ID } from "../utils/systemActor.js";
import { normalizeQrPaymentReference } from "../utils/qrPaymentReference.js";
import {
  walletFreshStartCollection,
  walletFreshStartId,
  walletFreshStartKey,
} from "../services/prepaid/walletCutoverPolicy.js";

const actor = new ObjectId(SYSTEM_ACTOR_ID.toString());
const action = "STATIC_QR_WALLET_FRESH_START_APPLIED";
const openStatements = ["ISSUED", "PARTIALLY_PAID", "OVERDUE"];
const creditBalances = [
  "requestedCreditLimitMinor",
  "approvedCreditLimitMinor",
  "reservedCreditMinor",
  "unbilledCreditMinor",
  "invoicedOutstandingMinor",
  "customerAdvanceBalanceMinor",
  "reservedAdvanceMinor",
];
export const walletFreshStartRequiredIndexes = [
  {
    collection: "prepaidaccounts",
    key: { tenantId: 1, businessAccountId: 1 },
    name: "tenant_business_wallet",
  },
  {
    collection: "prepaidtransactions",
    key: { tenantId: 1, idempotencyKey: 1 },
    name: "tenant_wallet_transaction_idempotency",
  },
  {
    collection: "walletreservations",
    key: { tenantId: 1, targetKey: 1 },
    name: "tenant_wallet_reservation_target",
  },
  {
    collection: "wallettopups",
    key: { tenantId: 1, idempotencyKey: 1 },
    name: "tenant_wallet_topup_request",
  },
  {
    collection: "qrpaymentreferences",
    key: { tenantId: 1, normalizedReference: 1 },
    name: "tenant_bank_reference_once",
  },
  {
    collection: "walletrecoveries",
    key: { tenantId: 1, sourceType: 1, sourceId: 1, shipmentDraftId: 1, amendmentId: 1 },
    name: "tenant_wallet_recovery_source_target",
  },
  {
    collection: "walletrecoverypayments",
    key: { tenantId: 1, idempotencyKey: 1 },
    name: "tenant_wallet_recovery_payment_idempotency",
  },
] as const;

export type WalletFreshStartReport = {
  tenantId: ObjectId;
  alreadyApplied: boolean;
  accounts: number;
  walletsToCreate: number;
  walletsToReset: number;
  cashToRetireMinor: number;
  creditAccountsToClose: number;
  unlinkedLegacyCreditAccounts: number;
  statementsToVoid: number;
  externalRefundsRequiringReview: number;
  blockers: string[];
};
export type WalletFreshStartApproval = {
  changeId: string;
  backupReference: string;
  runId: string;
};

function validMinor(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Read-only: no index creation, automatic balance repair, or provider calls. */
export async function inspectWalletFreshStart(
  db: Db,
  session?: ClientSession,
): Promise<WalletFreshStartReport> {
  const options = { session, maxTimeMS: 20_000 };
  const tenants = await db
    .collection("tenants")
    .find({ kind: "SWIFTLINE" }, options)
    .limit(2)
    .toArray();
  if (tenants.length !== 1 || tenants[0]?.status !== "ACTIVE")
    throw new Error("Exactly one active Swiftline tenant is required.");
  const tenantId = tenants[0]!._id;
  const report: WalletFreshStartReport = {
    tenantId,
    alreadyApplied: false,
    accounts: 0,
    walletsToCreate: 0,
    walletsToReset: 0,
    cashToRetireMinor: 0,
    creditAccountsToClose: 0,
    unlinkedLegacyCreditAccounts: 0,
    statementsToVoid: 0,
    externalRefundsRequiringReview: 0,
    blockers: [],
  };
  const marker = await db
    .collection(walletFreshStartCollection)
    .findOne({ _id: walletFreshStartId(tenantId) }, options);
  if (marker) {
    if (
      !marker.tenantId?.equals(tenantId) ||
      marker.policyKey !== walletFreshStartKey ||
      !(marker.activatedAt instanceof Date) ||
      !Number.isFinite(marker.activatedAt.getTime())
    ) {
      throw new Error(
        "Wallet fresh-start completion marker is inconsistent. Do not reset balances.",
      );
    }
    return { ...report, alreadyApplied: true };
  }
  if (
    await db
      .collection("auditlogs")
      .findOne({ _id: walletFreshStartId(tenantId, "audit") }, options)
  ) {
    report.blockers.push(
      "A completion audit exists without its wallet launch marker. Restore the reviewed marker; never reset again.",
    );
  }
  for (const required of walletFreshStartRequiredIndexes) {
    const indexes = await db
      .collection(required.collection)
      .listIndexes()
      .toArray()
      .catch((error) => {
        if ((error as { code?: number }).code === 26) return [];
        throw error;
      });
    if (
      !indexes.some(
        (index) =>
          index.unique === true &&
          !index.partialFilterExpression &&
          !index.sparse &&
          JSON.stringify(index.key) === JSON.stringify(required.key),
      )
    ) {
      report.blockers.push(
        `${required.collection}: install the required unique ${required.name} index through reviewed additive wallet preparation.`,
      );
    }
  }
  const accounts = await db
    .collection("businessaccounts")
    .find({ tenantId, accountKind: { $ne: "INDIVIDUAL_SENTINEL" } }, options)
    .toArray();
  const accountIds = accounts.map((account) => account._id);
  const known = new Set(accountIds.map(String));
  report.accounts = accounts.length;
  // Include matching parents to detect financial records incorrectly assigned to
  // another tenant or missing ownership; never silently adopt those records.
  const candidates = {
    $or: [{ tenantId }, { businessAccountId: { $in: accountIds } }],
  };
  for (const name of [
    "prepaidaccounts",
    "businesscreditaccounts",
    "creditbillingstatements",
    "prepaidtransactions",
    "walletreservations",
    "wallettopups",
  ]) {
    if (
      ["prepaidtransactions", "walletreservations", "wallettopups"].includes(
        name,
      )
    ) {
      if (
        await db
          .collection(name)
          .countDocuments(
            { tenantId, walletLaunchKey: walletFreshStartKey },
            options,
          )
      ) {
        report.blockers.push(
          `${name}: current launch records exist without their completion marker. Never reset these funds.`,
        );
      }
      if (
        await db.collection(name).countDocuments(
          {
            $and: [
              candidates,
              {
                $or: [
                  { tenantId: { $ne: tenantId } },
                  { businessAccountId: { $nin: accountIds } },
                ],
              },
            ],
          },
          options,
        )
      ) {
        report.blockers.push(
          `${name}: missing/mismatched tenant or business ownership requires review.`,
        );
      }
      if (
        name === "prepaidtransactions" &&
        (await db.collection(name).countDocuments(
          {
            tenantId,
            idempotencyKey: { $regex: `^${walletFreshStartKey}:` },
          },
          options,
        ))
      ) {
        report.blockers.push(
          "A reset adjustment exists without a completion marker. Investigate the partial state.",
        );
      }
      continue;
    }
    let records = await db.collection(name).find(candidates, options).toArray();
    if (name === "businesscreditaccounts") {
      // Deleted businesses cannot receive a new wallet. Keep their legacy credit
      // evidence untouched; a parent in another tenant still blocks the cutover.
      const unlinked = records.filter(
        (row) =>
          row.tenantId?.equals(tenantId) &&
          row.businessAccountId instanceof ObjectId &&
          !known.has(String(row.businessAccountId)),
      );
      const parents = await db
        .collection("businessaccounts")
        .find(
          { _id: { $in: unlinked.map((row) => row.businessAccountId) } },
          options,
        )
        .project({ _id: 1 })
        .toArray();
      const parentIds = new Set(parents.map((row) => String(row._id)));
      const orphanIds = new Set(
        unlinked
          .filter((row) => !parentIds.has(String(row.businessAccountId)))
          .map((row) => String(row._id)),
      );
      report.unlinkedLegacyCreditAccounts = orphanIds.size;
      records = records.filter((row) => !orphanIds.has(String(row._id)));
    }
    if (
      records.some(
        (row) =>
          !row.tenantId?.equals(tenantId) ||
          !known.has(String(row.businessAccountId)),
      )
    ) {
      report.blockers.push(
        `${name}: missing/mismatched tenant or business ownership requires review.`,
      );
    }
    if (name === "prepaidaccounts") {
      report.walletsToReset = records.length;
      report.walletsToCreate =
        accounts.length -
        new Set(records.map((row) => String(row.businessAccountId))).size;
      if (
        new Set(records.map((row) => String(row.businessAccountId))).size !==
        records.length
      )
        report.blockers.push("Duplicate business wallets require review.");
      for (const wallet of records) {
        if (wallet.walletStartedAt != null)
          report.blockers.push(
            `prepaidaccounts:${wallet._id}: wallet launch metadata exists without its completion marker.`,
          );
        if (
          wallet.currency !== "INR" ||
          !validMinor(wallet.cashBalanceMinor) ||
          !validMinor(wallet.reservedBalanceMinor) ||
          !validMinor(wallet.version ?? 0) ||
          wallet.version === Number.MAX_SAFE_INTEGER ||
          ![0, 1].includes(wallet.walletPolicyVersion ?? 0) ||
          !["ACTIVE", "SUSPENDED", "CLOSED"].includes(wallet.status)
        ) {
          report.blockers.push(
            `prepaidaccounts:${wallet._id}: invalid currency, balance, version or policy.`,
          );
          continue;
        }
        if (wallet.reservedBalanceMinor !== 0)
          report.blockers.push(
            `prepaidaccounts:${wallet._id}: release held funds through their workflow.`,
          );
        report.cashToRetireMinor += wallet.cashBalanceMinor;
      }
    }
    if (name === "businesscreditaccounts") {
      report.creditAccountsToClose = records.length;
      if (
        records.some(
          (row) =>
            (row.currency != null && row.currency !== "INR") ||
            creditBalances.some((field) => !validMinor(row[field] ?? 0)) ||
            !validMinor(row.version ?? 0) ||
            row.version === Number.MAX_SAFE_INTEGER,
        )
      ) {
        report.blockers.push("Legacy credit balances or versions are invalid.");
      }
      if (
        records.some(
          (row) =>
            (row.reservedCreditMinor ?? 0) !== 0 ||
            (row.reservedAdvanceMinor ?? 0) !== 0,
        )
      ) {
        report.blockers.push(
          "Release legacy credit/advance reservations through their workflow first.",
        );
      }
    }
    if (name === "creditbillingstatements")
      report.statementsToVoid = records.filter((row) =>
        openStatements.includes(row.status),
      ).length;
  }
  if (!Number.isSafeInteger(report.cashToRetireMinor))
    report.blockers.push("Wallet total exceeds the safe integer range.");
  for (const [name, query] of [
    ["walletreservations", { status: "HELD" }],
    ["wallettopups", { status: "SUBMITTED" }],
    [
      "balancereservations",
      { status: { $in: ["ACTIVE", "CONSUMING", "REVIEW_REQUIRED"] } },
    ],
    [
      "shipmentfundings",
      {
        source: "BUSINESS_WALLET",
        status: { $in: ["SECURED", "CONSUMING", "REVIEW_REQUIRED"] },
      },
    ],
    [
      "shipmentamendments",
      {
        paymentSource: {
          $in: ["BUSINESS_WALLET", "BUSINESS_ACCOUNT", "CLIENT_PREPAID"],
        },
        paymentStatus: "SECURED",
      },
    ],
    ["shipmentrefundpayouts", { status: "PENDING_VERIFICATION" }],
    ["shipmentcancellations", { status: "AWAITING_REFUND_VERIFICATION" }],
    [
      "shipmentamendments",
      {
        status: { $in: ["REQUESTED", "PAYMENT_SECURED"] },
        refundStatus: "PENDING_VERIFICATION",
      },
    ],
  ] as const) {
    if (
      await db.collection(name).countDocuments({ tenantId, ...query }, options)
    )
      report.blockers.push(
        `${name}: resolve pending financial activity before cutover.`,
      );
  }
  const verifiedReductions = db
    .collection("shipmentamendments")
    .find(
      {
        tenantId,
        status: { $in: ["REQUESTED", "PAYMENT_SECURED"] },
        refundStatus: "REFUND_VERIFIED",
      },
      options,
    );
  for await (const amendment of verifiedReductions) {
    const delta = amendment.fundingPreview?.deltaAmountMinor;
    // An already paid and verified external refund cannot change wallet funds.
    // Preserve the open amendment; do not approve/reject it just to launch wallets.
    const payout =
      Number.isSafeInteger(delta) && delta < 0 && amendment.refundPayoutId
        ? await db
            .collection("shipmentrefundpayouts")
            .findOne(
              {
                _id: amendment.refundPayoutId,
                tenantId,
                businessAccountId: amendment.businessAccountId,
                shipmentDraftId: amendment.shipmentDraftId,
                amendmentId: amendment._id,
                purpose: "AMENDMENT",
                status: "VERIFIED",
                amountMinor: -delta,
              },
              options,
            )
        : null;
    if (!payout)
      report.blockers.push(
        `shipmentamendments:${amendment._id}: the verified refund must match a complete external payout before cutover.`,
      );
  }
  // External gateway refunds cannot change this wallet. Preserve and report
  // them; runtime safeguards block another payout until their outcome is known.
  report.externalRefundsRequiringReview = await db
    .collection("shipmentdirectpayments")
    .countDocuments(
      { tenantId, status: { $in: ["REFUND_PENDING", "REVIEW_REQUIRED"] } },
      options,
    );
  for (const [collection, prefix] of [
    ["shipmentqrpayments", "SHIPMENT_QR"],
    ["wallettopups", "WALLET_TOPUP"],
  ] as const) {
    const rows = db
      .collection(collection)
      .find(
        { tenantId, status: { $in: ["SUBMITTED", "APPROVED"] } },
        { ...options, projection: { normalizedReference: 1, utr: 1 } },
      );
    for await (const row of rows) {
      if (
        !row.normalizedReference ||
        row.normalizedReference !==
          normalizeQrPaymentReference(
            typeof row.utr === "string" ? row.utr : "",
          ) ||
        !(await db.collection("qrpaymentreferences").findOne(
          {
            tenantId,
            normalizedReference: row.normalizedReference,
            ownerKey: `${prefix}:${row._id}`,
          },
          options,
        ))
      ) {
        report.blockers.push(
          `${collection}:${row._id}: the active bank reference must be reconciled and claimed before cutover.`,
        );
      }
    }
  }
  return report;
}

/** Atomic, once per tenant. Caller must pause all old and new financial writers. */
export async function applyWalletFreshStart(
  db: Db,
  approval: WalletFreshStartApproval,
): Promise<WalletFreshStartReport> {
  if (
    Object.values(approval).some((value) => !value?.trim()) ||
    !approval.changeId ||
    !approval.backupReference ||
    !approval.runId
  ) {
    throw new Error("A change ID, backup reference and run ID are required.");
  }
  const metadata: WalletFreshStartApproval = {
    changeId: approval.changeId.trim(),
    backupReference: approval.backupReference.trim(),
    runId: approval.runId.trim(),
  };
  const session = db.client.startSession();
  try {
    return await session.withTransaction(
      async () => {
        const before = await inspectWalletFreshStart(db, session);
        if (before.alreadyApplied) return before;
        if (before.blockers.length)
          throw new Error(
            `Wallet fresh-start blocked: ${before.blockers.join(" ")}`,
          );
        const tenantId = before.tenantId;
        const at = new Date();
        // Deterministic _id serializes concurrent cutovers without requiring new
        // indexes. This marker commits with snapshots, adjustments and activation.
        await db.collection(walletFreshStartCollection).insertOne(
          {
            _id: walletFreshStartId(tenantId),
            tenantId,
            policyKey: walletFreshStartKey,
            activatedAt: at,
            ...metadata,
            before,
          },
          { session },
        );
        async function snapshot(
          collection: string,
          record: Document,
          changes: Document,
        ) {
          await db.collection("auditlogs").insertOne(
            {
              _id: walletFreshStartId(tenantId, `${collection}:${record._id}`),
              tenantId,
              action,
              entityType: "BUSINESS_ACCOUNT",
              entityId: record.businessAccountId,
              performedBy: actor,
              performedAt: at,
              metadata: {
                policyKey: walletFreshStartKey,
                ...metadata,
                collection,
                recordId: record._id,
                before: record,
                after: changes,
              },
            },
            { session },
          );
          await db
            .collection(collection)
            .updateOne(
              { _id: record._id, tenantId },
              { $set: changes },
              { session },
            );
        }
        const accounts = await db
          .collection("businessaccounts")
          .find(
            { tenantId, accountKind: { $ne: "INDIVIDUAL_SENTINEL" } },
            { session },
          )
          .toArray();
        for (const account of accounts) {
          const wallet = await db
            .collection("prepaidaccounts")
            .findOne({ tenantId, businessAccountId: account._id }, { session });
          if (wallet) {
            await snapshot("prepaidaccounts", wallet, {
              cashBalanceMinor: 0,
              reservedBalanceMinor: 0,
              walletPolicyVersion: 1,
              walletStartedAt: at,
              version: (wallet.version ?? 0) + 1,
              fundingCycleSequence: 0,
              fundingCycleBaselineMinor: 0,
              fundingCycleStartedAt: null,
              lowBalanceAlertedCycle: null,
              updatedAt: at,
            });
            if (wallet.cashBalanceMinor > 0)
              await db.collection("prepaidtransactions").insertOne(
                {
                  tenantId,
                  businessAccountId: account._id,
                  branchId: account.assignedBranch ?? null,
                  transactionType: "ADMIN_DEBIT",
                  direction: "DEBIT",
                  amountMinor: wallet.cashBalanceMinor,
                  currency: "INR",
                  referenceType: "ADMIN_ADJUSTMENT",
                  referenceId: wallet._id,
                  idempotencyKey: `${walletFreshStartKey}:${wallet._id}`,
                  paymentSource: "CLIENT_PREPAID",
                  walletPolicyVersion: 0,
                  cashBalanceBeforeMinor: wallet.cashBalanceMinor,
                  cashBalanceAfterMinor: 0,
                  reservedBalanceBeforeMinor: 0,
                  reservedBalanceAfterMinor: 0,
                  description:
                    "Approved retirement of historical wallet funds at the static QR wallet launch.",
                  createdBy: actor,
                  createdAt: at,
                },
                { session },
              );
          } else {
            const fresh = {
              _id: new ObjectId(),
              tenantId,
              businessAccountId: account._id,
              currency: "INR",
              cashBalanceMinor: 0,
              reservedBalanceMinor: 0,
              walletPolicyVersion: 1,
              walletStartedAt: at,
              status: "ACTIVE",
              version: 0,
              minimumBalanceWarningMinor: 0,
              fundingCycleSequence: 0,
              fundingCycleBaselineMinor: 0,
              fundingCycleStartedAt: null,
              lowBalanceAlertedCycle: null,
              createdAt: at,
              updatedAt: at,
            };
            await db
              .collection("prepaidaccounts")
              .insertOne(fresh, { session });
            await db.collection("auditlogs").insertOne(
              {
                _id: walletFreshStartId(
                  tenantId,
                  `prepaidaccounts:${fresh._id}`,
                ),
                tenantId,
                action,
                entityType: "BUSINESS_ACCOUNT",
                entityId: account._id,
                performedBy: actor,
                performedAt: at,
                metadata: {
                  policyKey: walletFreshStartKey,
                  ...metadata,
                  collection: "prepaidaccounts",
                  recordId: fresh._id,
                  before: null,
                  after: fresh,
                },
              },
              { session },
            );
          }
        }
        for (const record of await db
          .collection("businesscreditaccounts")
          .find(
            {
              tenantId,
              businessAccountId: {
                $in: accounts.map((account) => account._id),
              },
            },
            { session },
          )
          .toArray()) {
          await snapshot("businesscreditaccounts", record, {
            ...Object.fromEntries(creditBalances.map((field) => [field, 0])),
            status: "CLOSED",
            version: (record.version ?? 0) + 1,
            updatedAt: at,
          });
        }
        for (const record of await db
          .collection("creditbillingstatements")
          .find({ tenantId, status: { $in: openStatements } }, { session })
          .toArray()) {
          // Preserve all original amounts/allocations. VOID records are not debts
          // or evidence of payment; no invoice is marked paid by this operation.
          await snapshot("creditbillingstatements", record, {
            status: "VOID",
            retiredAt: at,
            retirementReason: walletFreshStartKey,
            updatedAt: at,
          });
        }
        const badWallets = await db
          .collection("prepaidaccounts")
          .countDocuments(
            {
              tenantId,
              $or: [
                { cashBalanceMinor: { $ne: 0 } },
                { reservedBalanceMinor: { $ne: 0 } },
                { walletPolicyVersion: { $ne: 1 } },
                { walletStartedAt: { $ne: at } },
              ],
            },
            { session },
          );
        const walletCount = await db
          .collection("prepaidaccounts")
          .countDocuments({ tenantId }, { session });
        const pendingStatements = await db
          .collection("creditbillingstatements")
          .countDocuments(
            { tenantId, status: { $in: openStatements } },
            { session },
          );
        if (badWallets || walletCount !== accounts.length || pendingStatements)
          throw new Error(
            "Wallet fresh-start postflight failed; all changes will roll back.",
          );
        await db.collection("auditlogs").insertOne(
          {
            _id: walletFreshStartId(tenantId, "audit"),
            tenantId,
            action,
            entityType: "TENANT",
            entityId: tenantId,
            performedBy: actor,
            performedAt: at,
            metadata: { policyKey: walletFreshStartKey, ...metadata, before },
          },
          { session },
        );
        return { ...before, alreadyApplied: true };
      },
      { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } },
    );
  } catch (error) {
    // A concurrent completed run is a safe no-op, never a second reset.
    if ((error as { code?: number }).code === 11000) {
      const report = await inspectWalletFreshStart(db);
      if (report.alreadyApplied) return report;
    }
    throw error;
  } finally {
    await session.endSession();
  }
}
