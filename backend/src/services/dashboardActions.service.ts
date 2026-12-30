import mongoose, { type Model } from "mongoose";
import { Branch } from "../models/branch.model.js";
import { BusinessAccount } from "../models/businessAccount.model.js";
import {
  BusinessAccountMember,
  shipmentBookingRoles,
  type BusinessAccountMemberRole,
} from "../models/businessAccountMember.model.js";
import { Claim } from "../models/claim.model.js";
import { DpdShipment } from "../models/dpdShipment.model.js";
import { DriverProfile } from "../models/driverProfile.model.js";
import { FlightException } from "../models/flightException.model.js";
import { OperationsManifest } from "../models/operationsManifest.model.js";
import { PickupAttempt } from "../models/pickupAttempt.model.js";
import { PickupRequest } from "../models/pickupRequest.model.js";
import { DeliveryAssignment, PodRevision } from "../models/pod.model.js";
import { ShipmentAmendment } from "../models/shipmentAmendment.model.js";
import { ShipmentCancellation } from "../models/shipmentCancellation.model.js";
import { ShipmentDraft } from "../models/shipmentDraft.model.js";
import { ShipmentEvent } from "../models/shipmentEvent.model.js";
import { ShipmentQrPayment } from "../models/shipmentQrPayment.model.js";
import { ShipmentQuote } from "../models/shipmentQuote.model.js";
import { ShipmentRefundPayout } from "../models/shipmentRefundPayout.model.js";
import { SupportTicket } from "../models/supportTicket.model.js";
import { WalletRecovery } from "../models/walletRecovery.model.js";
import { WalletTopUp } from "../models/walletTopUp.model.js";
import { clientCan } from "./claims/claimPermissions.js";
import { collectClientAttention } from "./clientAttention.service.js";
import { buildDeliveryEstimates } from "./shipmentTracking.service.js";

export type ActionTone = "critical" | "warning" | "info";
export type ActionRecord = {
  id: string;
  reference: string;
  detail: string;
  accountName?: string;
  status: string;
  href: string;
  actionLabel: string;
  at: string | null;
};
export type ActionTask = {
  id: string;
  label: string;
  detail: string;
  category: string;
  tone: ActionTone;
  count: number;
  href: string;
};
type Queue = Omit<ActionTask, "count" | "href"> & {
  destination?: string;
  count: () => Promise<number>;
  records: (page: number) => Promise<ActionRecord[]>;
};
type Row = Record<string, unknown>;
export const actionPageSize = 25;
const id = (value: unknown) => String(value ?? "");
const text = (value: unknown) => (typeof value === "string" ? value : "");
const at = (value: unknown) =>
  value instanceof Date ? value.toISOString() : null;
const lazy = <T>(work: () => Promise<T>) => {
  let result: Promise<T> | undefined;
  return () => (result ??= work());
};

// Counts and drill-downs share the same filter. No browser-side page length is
// used as a total, and records leave the queue as soon as their condition clears.
function queue<T>(
  meta: Omit<Queue, "count" | "records">,
  model: Model<T>,
  filter: () => Promise<Record<string, unknown>>,
  select: string,
  record: (row: Row) => Omit<ActionRecord, "id" | "at" | "status">,
): Queue {
  return {
    ...meta,
    count: async () => model.countDocuments(await filter()).exec(),
    records: async (page) => {
      const rows = await model
        .find(await filter())
        .select(`${select} businessAccountId businessAccount shipmentDraftId businessAccountName`)
        .sort({ createdAt: 1, _id: 1 })
        .skip((page - 1) * actionPageSize)
        .limit(actionPageSize)
        .lean()
        .exec();
      if (!rows.length) return [];
      const records = rows as Row[];
      const draftIds = [...new Set(records.map((row) => id(model.modelName === "ShipmentDraft" ? row._id : row.shipmentDraftId)))]
        .filter((value) => mongoose.Types.ObjectId.isValid(value))
        .map((value) => new mongoose.Types.ObjectId(value));
      const [drafts, bookings] = draftIds.length ? await Promise.all([
        ShipmentDraft.find({ _id: { $in: draftIds } }).select("businessAccountId")
          .lean<{ _id: mongoose.Types.ObjectId; businessAccountId: mongoose.Types.ObjectId }[]>().exec(),
        DpdShipment.find({ shipmentDraftId: { $in: draftIds } }).select("shipmentDraftId swiftlineTrackingNumber")
          .lean<{ shipmentDraftId: mongoose.Types.ObjectId; swiftlineTrackingNumber?: string }[]>().exec(),
      ]) : [[], []];
      const accountByDraft = new Map(drafts.map((draft) => [id(draft._id), draft.businessAccountId]));
      const referenceByDraft = new Map(bookings.map((booking) => [id(booking.shipmentDraftId), booking.swiftlineTrackingNumber]));
      const accountFor = (row: Row) => row.businessAccountId ?? row.businessAccount ?? accountByDraft.get(id(row.shipmentDraftId));
      const accountIds = [...new Set(records.map(accountFor).filter(Boolean).map(String))];
      const accounts = accountIds.length ? await BusinessAccount.find({ _id: { $in: accountIds } })
        .select("accountId company.companyName").lean().exec() : [];
      const namesByAccount = new Map(accounts.map((account) => [id(account._id), account.company?.companyName || account.accountId]));
      return rows.map((value) => {
        const row = value as Row;
        return {
          id: id(row._id),
          at: at(row.createdAt),
          status: text(row.status),
          ...record({ ...row, shipmentReference: referenceByDraft.get(id(row.shipmentDraftId)) }),
          accountName: text(row.businessAccountName) || namesByAccount.get(id(accountFor(row))) || undefined,
        };
      });
    },
  };
}

export function actionQueueHref(
  audience: "staff" | "client",
  taskId: string,
  scope = "",
) {
  return `/${audience === "staff" ? "dashboard" : "client"}/action-queues/${encodeURIComponent(taskId)}${scope ? `?${scope}` : ""}`;
}

export async function summarizeActionQueues(
  queues: Queue[],
  audience: "staff" | "client",
  scope = "",
) {
  const results = await Promise.allSettled(
    queues.map(async (item) => ({
      id: item.id,
      label: item.label,
      detail: item.detail,
      category: item.category,
      tone: item.tone,
      count: await item.count(),
      href: item.destination ?? actionQueueHref(audience, item.id, scope),
    })),
  );
  const tasks: ActionTask[] = [];
  const unavailable: string[] = [];
  results.forEach((result, index) => {
    if (result.status === "fulfilled") {
      if (result.value.count > 0) tasks.push(result.value);
    } else {
      unavailable.push(queues[index]!.label);
      console.error("Dashboard action queue failed", {
        queue: queues[index]!.id,
        error: result.reason,
      });
    }
  });
  const order = { critical: 0, warning: 1, info: 2 };
  tasks.sort((a, b) => order[a.tone] - order[b.tone]);
  return { tasks, unavailable, generatedAt: new Date().toISOString() };
}

export async function readActionQueue(
  queues: Queue[],
  taskId: string,
  page: number,
) {
  const item = queues.find((candidate) => candidate.id === taskId);
  if (!item) return null;
  const [total, records] = await Promise.all([
    item.count(),
    item.records(page),
  ]);
  return {
    queue: {
      id: item.id,
      label: item.label,
      detail: item.detail,
      category: item.category,
      tone: item.tone,
    },
    records,
    pagination: {
      page,
      limit: actionPageSize,
      total,
      totalPages: Math.ceil(total / actionPageSize),
    },
  };
}

export type StaffActionActor = {
  userId: mongoose.Types.ObjectId;
  role: string;
  branchIds: mongoose.Types.ObjectId[] | null;
};

export async function staffActionQueues(
  actor: StaffActionActor,
  now = new Date(),
): Promise<Queue[]> {
  if (!["admin", "operations", "finance", "delivery"].includes(actor.role))
    return [];
  // Several older operational models are branch-owned rather than tenant-owned.
  // Resolve branches through the tenant-scoped Branch model, including for admin.
  const branchIds = await Branch.distinct(
    "_id",
    actor.branchIds === null ? {} : { _id: { $in: actor.branchIds } },
  ).exec();
  const branchScope = { branchId: { $in: branchIds } };
  const queues: Queue[] = [];
  const operational = ["admin", "operations"].includes(actor.role);
  const profile =
    actor.role === "delivery"
      ? await DriverProfile.findOne({ userId: actor.userId, status: "ACTIVE" })
          .select("_id deliverySubrole")
          .lean()
          .exec()
      : null;
  const managesPickups =
    operational || profile?.deliverySubrole === "SUPERVISOR";
  const pickupIds = lazy(async () =>
    PickupRequest.distinct("_id", {
      ...branchScope,
      status: {
        $nin: [
          "CANCELLED",
          "CLOSED_UNSUCCESSFUL",
          "RECEIVED_AT_DELHI_HUB",
          "COMPLETED_WITH_MISSING_PARCELS",
        ],
      },
    }).exec(),
  );
  const pickupRecord = (row: Row) => ({
    reference: text(row.requestNumber),
    detail: text(row.businessAccountName),
    href: `${operational ? "/dashboard/pickups" : "/driver"}?pickupId=${id(row._id)}#pickup-action`,
    actionLabel: "Open pickup",
  });
  const pickupSelect = "requestNumber businessAccountName status createdAt";
  if (managesPickups) {
    const addPickup = (
      taskId: string,
      label: string,
      detail: string,
      tone: ActionTone,
      filter: Record<string, unknown>,
    ) => {
      queues.push(
        queue(
          { id: taskId, label, detail, tone, category: "Pickups" },
          PickupRequest,
          async () => ({ ...branchScope, ...filter }),
          pickupSelect,
          pickupRecord,
        ),
      );
    };
    addPickup(
      "pickup-requested",
      "Pickup requests awaiting confirmation",
      "Review the client's request and confirm the collection.",
      "warning",
      { status: "REQUESTED" },
    );
    addPickup(
      "pickup-exceptions",
      "Pickups needing intervention",
      "Resolve missed, incomplete or flagged collections.",
      "critical",
      { status: { $in: ["MISSED", "ACTION_REQUIRED", "PARTIALLY_COLLECTED"] } },
    );
    addPickup(
      "pickup-due",
      "Scheduled pickups due to start",
      "The dispatch time has arrived and collection has not started.",
      "warning",
      {
        status: { $in: ["CONFIRMED", "DRIVER_ASSIGNED"] },
        pickupStartedAt: null,
        $or: [
          { dispatchAt: { $lte: now } },
          { dispatchAt: null, "confirmedWindow.startAt": { $lte: now } },
        ],
      },
    );
    addPickup(
      "pickup-hub",
      "Pickups awaiting Delhi hub receipt",
      "Record the parcels received at the hub.",
      "info",
      {
        status: { $in: ["IN_PROGRESS", "COLLECTED"] },
        $or: [
          { status: "COLLECTED" },
          { "expectedDelhiArrival.exactAt": { $lte: now } },
          {
            "expectedDelhiArrival.date": { $type: "date" },
            "expectedDelhiArrival.window": {
              $in: ["MORNING", "AFTERNOON", "EVENING"],
            },
            $expr: {
              $lte: [
                {
                  $add: [
                    "$expectedDelhiArrival.date",
                    {
                      $switch: {
                        branches: [
                          {
                            case: {
                              $eq: ["$expectedDelhiArrival.window", "MORNING"],
                            },
                            then: 12 * 3_600_000,
                          },
                          {
                            case: {
                              $eq: [
                                "$expectedDelhiArrival.window",
                                "AFTERNOON",
                              ],
                            },
                            then: 17 * 3_600_000,
                          },
                        ],
                        default: 22 * 3_600_000,
                      },
                    },
                  ],
                },
                now,
              ],
            },
          },
        ],
      },
    );
    queues.push(
      queue(
        {
          id: "pickup-otp",
          label: "Pickup OTP exceptions to review",
          detail:
            "Approve or reject the current attempt's verification exception.",
          tone: "critical",
          category: "Pickups",
        },
        PickupRequest,
        async () => ({
          ...branchScope,
          _id: { $in: await pickupIds() },
          currentAttemptId: {
            $in: await PickupAttempt.distinct("_id", {
              pickupRequestId: { $in: await pickupIds() },
              status: "PROOF_REVIEW_REQUIRED",
              otpExceptionRequestedAt: { $ne: null },
              otpExceptionApprovedAt: null,
              otpExceptionRejectedAt: null,
            }).exec(),
          },
        }),
        pickupSelect,
        pickupRecord,
      ),
    );
  }
  if (actor.role === "delivery" && profile) {
    queues.push(
      queue(
        {
          id: "my-pickups",
          label: "Your assigned pickup work",
          detail: "Accept and complete your active collections.",
          category: "Pickups",
          tone: "info",
        },
        PickupAttempt,
        async () => ({
          pickupRequestId: { $in: await pickupIds() },
          assignedDriverUserId: actor.userId,
          status: {
            $in: ["ASSIGNED", "ACCEPTED", "EN_ROUTE", "ARRIVED", "COLLECTING"],
          },
        }),
        "pickupRequestId status createdAt",
        (row) => ({
          reference: "Assigned collection",
          detail: "Continue this pickup attempt",
          href: `/driver?attemptId=${id(row._id)}`,
          actionLabel: "Continue pickup",
        }),
      ),
    );
    queues.push(
      queue(
        {
          id: "my-deliveries",
          label: "Your assigned delivery work",
          detail: "Complete your deliveries and submit proof of delivery.",
          category: "Delivery",
          tone: "info",
        },
        DeliveryAssignment,
        async () => ({
          ...branchScope,
          currentDeliveryPersonProfileId: profile._id,
          status: {
            $in: [
              "ASSIGNED",
              "ACCEPTED",
              "OUT_FOR_DELIVERY",
              "PARTIALLY_DELIVERED",
              "DELIVERY_FAILED",
              "RETURN_IN_PROGRESS",
            ],
          },
        }),
        "partnerReference status createdAt",
        (row) => ({
          reference: text(row.partnerReference),
          detail: "Continue this delivery",
          href: `/driver/deliveries/${id(row._id)}`,
          actionLabel: "Open delivery",
        }),
      ),
    );
  }
  if (operational) {
    const accounts = lazy(async () =>
      BusinessAccount.find(
        actor.role === "admin" ? {} : { assignedBranch: { $in: branchIds } },
      )
        .select("accountId")
        .lean()
        .exec(),
    );
    const accountCodes = new Map<string, string>();
    queues.push(
      queue(
        {
          id: "client-access",
          label: "Client access requests awaiting approval",
          detail: "Review requested business-account member access.",
          category: "Accounts",
          tone: "warning",
        },
        BusinessAccountMember,
        async () => {
          const rows = await accounts();
          for (const row of rows) accountCodes.set(id(row._id), row.accountId);
          return {
            businessAccount: { $in: rows.map((row) => row._id) },
            status: "pending_approval",
          };
        },
        "businessAccount status createdAt",
        (row) => ({
          reference: "Client access request",
          detail:
            accountCodes.get(id(row.businessAccount)) ||
            "Business account access",
          href: `/dashboard/business-accounts/${accountCodes.get(id(row.businessAccount))}?tab=access`,
          actionLabel: "Review access",
        }),
      ),
    );
    queues.push(
      queue(
        {
          id: "accounts",
          label: "Business accounts awaiting review",
          detail: "Review company details and KYC.",
          category: "Accounts",
          tone: "warning",
        },
        BusinessAccount,
        async () => ({
          status: "pending_review",
          ...(actor.role === "admin"
            ? {}
            : { assignedBranch: { $in: branchIds } }),
        }),
        "accountId company.companyName status createdAt",
        (row) => ({
          reference: text(row.accountId),
          detail: text((row.company as Row | undefined)?.companyName),
          href: `/dashboard/business-accounts/${text(row.accountId)}?tab=kyc`,
          actionLabel: "Review account",
        }),
      ),
    );
    queues.push(
      queue(
        {
          id: "amendments",
          label: "Amendments awaiting review",
          detail: "Review funded requests and their pricing impact.",
          category: "Shipments",
          tone: "warning",
        },
        ShipmentAmendment,
        async () => ({
          ...branchScope,
          status: { $in: ["REQUESTED", "PAYMENT_SECURED"] },
        }),
        "shipmentDraftId status createdAt",
        (row) => ({
          reference: text(row.shipmentReference) || "Shipment amendment",
          detail: "Review the requested changes",
          href: `/dashboard/amendments?amendmentId=${id(row._id)}`,
          actionLabel: "Review amendment",
        }),
      ),
    );
    queues.push(
      queue(
        {
          id: "cancellations",
          label: "Cancellation requests to settle",
          detail: "Review cancellation fees and settlement.",
          category: "Shipments",
          tone: "critical",
        },
        ShipmentCancellation,
        async () => ({ ...branchScope, status: "REQUESTED" }),
        "shipmentDraftId status createdAt",
        (row) => ({
          reference: text(row.shipmentReference) || "Cancellation request",
          detail: "Review cancellation and settlement",
          href: `/dashboard/cancellations?cancellationId=${id(row._id)}`,
          actionLabel: "Review cancellation",
        }),
      ),
    );
    queues.push(
      queue(
        {
          id: "quotes",
          label: "Quote requests to price",
          detail: "Clients are waiting for a final rate.",
          category: "Shipments",
          tone: "info",
        },
        ShipmentQuote,
        async () => ({ ...branchScope, status: "REQUESTED" }),
        "quoteNumber status createdAt",
        (row) => ({
          reference: text(row.quoteNumber),
          detail: "Prepare and publish a quote",
          href: `/dashboard/quote-requests/${id(row._id)}`,
          actionLabel: "Price quote",
        }),
      ),
    );
    queues.push(
      queue(
        {
          id: "tickets",
          label: "Support tickets needing staff action",
          detail:
            "New, assigned and ongoing tickets that are waiting on the team.",
          category: "Support",
          tone: "warning",
        },
        SupportTicket,
        async () => ({
          ...branchScope,
          status: {
            $in: ["OPEN", "ASSIGNED", "IN_PROGRESS", "ACTION_REQUIRED"],
          },
        }),
        "ticketNumber subject status createdAt",
        (row) => ({
          reference: text(row.ticketNumber),
          detail: text(row.subject),
          href: `/dashboard/tickets/${id(row._id)}`,
          actionLabel: "Open ticket",
        }),
      ),
    );
    queues.push(
      queue(
        {
          id: "qr-payments",
          label: "QR payments awaiting verification",
          detail: "Check submitted bank references.",
          category: "Payments",
          tone: "warning",
          destination: "/dashboard/payments/qr-verification?queue=qr",
        },
        ShipmentQrPayment,
        async () => ({ ...branchScope, status: "SUBMITTED", isActive: true }),
        "publicReference status createdAt",
        () => ({
          reference: "Submitted QR payment",
          detail: "Verify the payment reference",
          href: "/dashboard/payments/qr-verification?queue=qr",
          actionLabel: "Verify payment",
        }),
      ),
    );
    queues.push(
      queue(
        {
          id: "wallet-topups",
          label: "Wallet top-ups awaiting verification",
          detail: "Review submitted wallet funding references.",
          category: "Payments",
          tone: "warning",
          destination: "/dashboard/payments/qr-verification?queue=wallet",
        },
        WalletTopUp,
        async () => ({ ...branchScope, status: "SUBMITTED" }),
        "status createdAt",
        () => ({
          reference: "Wallet top-up",
          detail: "Review submitted funding",
          href: "/dashboard/payments/qr-verification?queue=wallet",
          actionLabel: "Verify top-up",
        }),
      ),
    );
    queues.push(
      queue(
        {
          id: "refunds",
          label: "Refund payouts awaiting verification",
          detail: "Confirm recorded refunds before financial closure.",
          category: "Payments",
          tone: "warning",
          destination: "/dashboard/payments/qr-verification?queue=refunds",
        },
        ShipmentRefundPayout,
        async () => ({ ...branchScope, status: "PENDING_VERIFICATION" }),
        "reference status createdAt",
        (row) => ({
          reference: text(row.reference),
          detail: "Verify the recorded refund",
          href: "/dashboard/payments/qr-verification?queue=refunds",
          actionLabel: "Verify refund",
        }),
      ),
    );
    queues.push(
      queue(
        {
          id: "wallet-recoveries",
          label: "Wallet recoveries outstanding",
          detail: "Resolve open and partially recovered balances.",
          category: "Payments",
          tone: "critical",
          destination: "/dashboard/payments/qr-verification?queue=recoveries",
        },
        WalletRecovery,
        async () => ({ ...branchScope, status: { $in: ["OPEN", "PARTIAL"] } }),
        "status createdAt",
        () => ({
          reference: "Outstanding recovery",
          detail: "Review the remaining balance",
          href: "/dashboard/payments/qr-verification?queue=recoveries",
          actionLabel: "Review recovery",
        }),
      ),
    );
    for (const [status, taskId, label] of [
      ["READY_TO_SEAL", "seal", "Manifests ready to seal"],
      ["SEALED", "dispatch", "Sealed manifests awaiting dispatch"],
    ] as const) {
      queues.push(
        queue(
          {
            id: taskId,
            label,
            detail:
              status === "SEALED"
                ? "Confirm the transport details and dispatch."
                : "Reconcile scans and seal the manifest.",
            category: "Shipments",
            tone: "info",
          },
          OperationsManifest,
          async () => ({ ...branchScope, status }),
          "manifestNumber status createdAt",
          (row) => ({
            reference: text(row.manifestNumber),
            detail: label,
            href: `/dashboard/operations-manifests/${id(row._id)}`,
            actionLabel:
              status === "SEALED" ? "Dispatch manifest" : "Seal manifest",
          }),
        ),
      );
    }
    queues.push(
      queue(
        {
          id: "flight-exceptions",
          label: "Flight exceptions to resolve",
          detail: "Review unresolved linehaul and connection exceptions.",
          category: "Shipments",
          tone: "critical",
        },
        FlightException,
        async () => ({
          ...branchScope,
          status: { $in: ["OPEN", "ACKNOWLEDGED", "IN_PROGRESS"] },
        }),
        "flightLinehaulId title status createdAt",
        (row) => ({
          reference: text(row.title),
          detail: "Resolve the flight exception",
          href: `/dashboard/flight-linehauls/${id(row.flightLinehaulId)}?exceptionId=${id(row._id)}#flight-exceptions`,
          actionLabel: "Review exception",
        }),
      ),
    );
  }
  if (managesPickups) {
    const assignmentIds = lazy(async () =>
      DeliveryAssignment.distinct("_id", branchScope).exec(),
    );
    queues.push(
      queue(
        {
          id: "pod-review",
          label: "Proof of delivery awaiting review",
          detail: "Review submitted proofs and pending signature exceptions.",
          category: "Delivery",
          tone: "warning",
        },
        PodRevision,
        async () => ({
          assignmentId: { $in: await assignmentIds() },
          $or: [
            { status: { $in: ["SUBMITTED", "UNDER_REVIEW"] } },
            { status: "DRAFT", signatureExceptionStatus: "PENDING" },
          ],
        }),
        "assignmentId status createdAt",
        (row) => ({
          reference: "Delivery proof",
          detail: "Review proof and signature evidence",
          href: `${operational ? "/dashboard/pod" : "/driver/pod"}?assignmentId=${id(row.assignmentId)}`,
          actionLabel: "Review POD",
        }),
      ),
    );
  }
  if (["admin", "operations", "finance"].includes(actor.role)) {
    if (operational)
      queues.push(
        queue(
          {
            id: "claims-review",
            label: "Claims requiring review",
            detail:
              "Investigate submitted claims and complete pending decisions.",
            category: "Claims",
            tone: "warning",
          },
          Claim,
          async () => ({
            ...branchScope,
            status: { $in: ["SUBMITTED", "UNDER_REVIEW", "PENDING_APPROVAL"] },
          }),
          "claimNumber status createdAt",
          (row) => ({
            reference: text(row.claimNumber),
            detail: "Review claim and supporting evidence",
            href: `/dashboard/claims/${id(row._id)}`,
            actionLabel: "Review claim",
          }),
        ),
      );
    queues.push(
      queue(
        {
          id: "claims-payment",
          label: "Claim settlements awaiting payment",
          detail: "Verify beneficiary details and record the approved payment.",
          category: "Claims",
          tone: "warning",
        },
        Claim,
        async () => ({
          ...branchScope,
          $or: [
            { status: "PAYMENT_PROCESSING" },
            {
              status: "DECIDED",
              acceptanceState: "ACCEPTED",
              decisionOutcome: {
                $in: ["FULLY_APPROVED", "PARTIALLY_APPROVED"],
              },
            },
          ],
        }),
        "claimNumber status createdAt",
        (row) => ({
          reference: text(row.claimNumber),
          detail: "Complete the approved settlement",
          href: `/dashboard/claims/${id(row._id)}#claim-payment`,
          actionLabel: "Open settlement",
        }),
      ),
    );
    queues.push(
      queue(
        {
          id: "claims-recovery",
          label: "Claim recoveries awaiting follow-up",
          detail: "Follow up carrier or insurer recovery balances.",
          category: "Claims",
          tone: "info",
        },
        Claim,
        async () => ({
          ...branchScope,
          recoveryState: { $in: ["SUBMITTED", "PARTIALLY_RECOVERED"] },
        }),
        "claimNumber status createdAt",
        (row) => ({
          reference: text(row.claimNumber),
          detail: "Review the outstanding recovery",
          href: `/dashboard/claims/${id(row._id)}#claim-payment`,
          actionLabel: "Review recovery",
        }),
      ),
    );
  }
  if (operational) {
    const shipments = lazy(async () => {
      const drafts = await ShipmentDraft.find({
        ...branchScope,
        deletedAt: null,
      })
        .select("consigneeEnteredAddress serviceType createdAt")
        .lean()
        .exec();
      const bookings = await DpdShipment.find({
        shipmentDraftId: { $in: drafts.map((draft) => draft._id) },
        status: "LABEL_RECEIVED",
      })
        .select("shipmentDraftId createdAt")
        .lean()
        .exec();
      const events = await ShipmentEvent.find({
        shipmentDraftId: {
          $in: bookings.map((booking) => booking.shipmentDraftId),
        },
      })
        .sort({ eventAt: -1, createdAt: -1 })
        .select("shipmentDraftId status holdReason eventAt")
        .lean()
        .exec();
      const eventsByDraft = new Map<string, typeof events>();
      for (const event of events) {
        const key = id(event.shipmentDraftId);
        const list = eventsByDraft.get(key) ?? [];
        list.push(event);
        eventsByDraft.set(key, list);
      }
      const bookedAt = new Map(
        bookings.map((booking) => [
          id(booking.shipmentDraftId),
          booking.createdAt,
        ]),
      );
      const estimates = await buildDeliveryEstimates(
        drafts
          .filter((draft) => bookedAt.has(id(draft._id)))
          .map((draft) => ({
            key: id(draft._id),
            draft,
            events: eventsByDraft.get(id(draft._id)) ?? [],
            bookingAt: bookedAt.get(id(draft._id)),
          })),
      );
      return {
        onHold: [...eventsByDraft]
          .filter(([, list]) => list[0]?.status === "ON_HOLD")
          .map(([key]) => new mongoose.Types.ObjectId(key)),
        delayed: [...estimates]
          .filter(([, estimate]) => estimate?.state === "DELAYED")
          .map(([key]) => new mongoose.Types.ObjectId(key)),
      };
    });
    for (const [taskId, label, tone] of [
      ["onHold", "Shipments on hold", "critical"],
      ["delayed", "Delayed shipments", "warning"],
    ] as const) {
      queues.push(
        queue(
          {
            id: taskId,
            label,
            tone,
            category: "Shipments",
            detail:
              taskId === "onHold"
                ? "Review the hold reason and resolve or release it."
                : "Follow up shipments past their delivery estimate.",
          },
          DpdShipment,
          async () => ({
            shipmentDraftId: { $in: (await shipments())[taskId] },
            status: "LABEL_RECEIVED",
          }),
          "swiftlineTrackingNumber shipmentDraftId status createdAt",
          (row) => ({
            reference: text(row.swiftlineTrackingNumber),
            detail: label,
            href: `/dashboard/shipments/${id(row.shipmentDraftId)}`,
            actionLabel: "Open shipment",
          }),
        ),
      );
    }
  }
  return queues;
}

export async function clientActionQueues(
  scope: {
    businessAccountId: mongoose.Types.ObjectId;
    branchIds: mongoose.Types.ObjectId[];
  },
  userId: mongoose.Types.ObjectId,
): Promise<Queue[]> {
  if (!scope.branchIds.length) return [];
  const membership = await BusinessAccountMember.findOne({
    user: userId,
    businessAccount: scope.businessAccountId,
    status: "active",
  })
    .select("role")
    .lean()
    .exec();
  if (!membership) return [];
  const role = membership.role as BusinessAccountMemberRole;
  const queues: Queue[] = [];
  const filter = {
    businessAccountId: scope.businessAccountId,
    branchId: { $in: scope.branchIds },
  };
  const books = shipmentBookingRoles.includes(role);
  if (books) {
    for (const [status, taskId, label] of [
      ["VALIDATION_FAILED", "validation", "Shipments failed validation"],
      ["NEEDS_REVIEW", "review", "Shipments needing your input"],
    ] as const) {
      queues.push(
        queue(
          {
            id: taskId,
            label,
            detail: "Correct the flagged shipment details to continue.",
            category: "Shipments",
            tone: status === "VALIDATION_FAILED" ? "critical" : "warning",
          },
          ShipmentDraft,
          async () => ({ ...filter, status, deletedAt: null }),
          "consigneeName status createdAt",
          (row) => ({
            reference: text(row.consigneeName) || "Shipment draft",
            detail: "Correct booking details",
            href: `/client/dpd-labels/${id(row._id)}`,
            actionLabel: "Correct shipment",
          }),
        ),
      );
    }
    const attention = lazy(async () =>
      (await collectClientAttention(scope)).actions.filter((action) =>
        ["UPLOAD_CLEARANCE_DOCUMENTS", "CONFIRM_CONSIGNEE_ADDRESS"].includes(
          action.type,
        ),
      ),
    );
    queues.push({
      id: "shipment-information",
      label: "Shipment documents or address confirmation needed",
      detail: "Complete the information requested for your booked shipments.",
      category: "Shipments",
      tone: "warning",
      count: async () => (await attention()).length,
      records: async (page) =>
        (await attention())
          .slice((page - 1) * actionPageSize, page * actionPageSize)
          .map((action) => ({
            id: action.id,
            reference: action.awb || action.label,
            detail: action.detail,
            status: "ACTION_REQUIRED",
            href: action.href,
            actionLabel: action.actionLabel,
            at: at(action.raisedAt),
          })),
    });
  }
  queues.push(
    queue(
      {
        id: "tickets",
        label: "Support tickets awaiting your reply",
        detail: "Our team is waiting for more information.",
        category: "Support",
        tone: "warning",
      },
      SupportTicket,
      async () => ({
        ...filter,
        status: { $in: ["WAITING_FOR_CUSTOMER", "ACTION_REQUIRED"] },
        ...(["account_owner", "account_admin"].includes(role)
          ? {}
          : { createdBy: userId }),
      }),
      "ticketNumber subject status createdAt",
      (row) => ({
        reference: text(row.ticketNumber),
        detail: text(row.subject),
        href: `/client/tickets/${id(row._id)}`,
        actionLabel: "Reply to ticket",
      }),
    ),
  );
  if (books) {
    queues.push(
      queue(
        {
          id: "quotes",
          label: "Quotes ready to book",
          detail: "Convert an available priced quote into a shipment.",
          category: "Shipments",
          tone: "info",
        },
        ShipmentQuote,
        async () => ({
          ...filter,
          status: "QUOTED",
          $or: [{ validUntil: null }, { validUntil: { $gt: new Date() } }],
        }),
        "quoteNumber status createdAt",
        (row) => ({
          reference: text(row.quoteNumber),
          detail: "Review and book this quote",
          href: `/client/quotes/${id(row._id)}`,
          actionLabel: "Open quote",
        }),
      ),
    );
    queues.push(
      queue(
        {
          id: "pickup-followup",
          label: "Pickup requests needing follow-up",
          detail:
            "Review a missed or flagged pickup and arrange the next step.",
          category: "Pickups",
          tone: "warning",
        },
        PickupRequest,
        async () => ({
          ...filter,
          status: { $in: ["MISSED", "ACTION_REQUIRED"] },
        }),
        "requestNumber status createdAt",
        (row) => ({
          reference: text(row.requestNumber),
          detail: "Review or reschedule collection",
          href: `/client/pickups?pickupId=${id(row._id)}#pickup-action`,
          actionLabel: "Review pickup",
        }),
      ),
    );
    queues.push(
      queue(
        {
          id: "amendment-payment",
          label: "Amendments awaiting payment",
          detail: "Secure the additional payment to continue the amendment.",
          category: "Payments",
          tone: "warning",
        },
        ShipmentAmendment,
        async () => ({ ...filter, status: "AWAITING_PAYMENT" }),
        "shipmentDraftId status createdAt",
        (row) => ({
          reference: "Shipment amendment",
          detail: "Complete the pending payment",
          href: `/client/shipments/${id(row.shipmentDraftId)}#shipment-amendment`,
          actionLabel: "Complete payment",
        }),
      ),
    );
  }
  if (clientCan(role, "UPLOAD_DOCUMENT"))
    queues.push(
      queue(
        {
          id: "claim-documents",
          label: "Claims waiting for your information",
          detail: "Provide the documents or information requested by the team.",
          category: "Claims",
          tone: "warning",
        },
        Claim,
        async () => ({
          ...filter,
          status: { $in: ["DOCUMENTS_PENDING", "NEEDS_INFORMATION"] },
        }),
        "claimNumber status createdAt",
        (row) => ({
          reference: text(row.claimNumber),
          detail: "Complete the requested evidence",
          href: `/client/claims/${id(row._id)}`,
          actionLabel: "Open claim",
        }),
      ),
    );
  if (clientCan(role, "ACCEPT_SETTLEMENT"))
    queues.push(
      queue(
        {
          id: "claim-decisions",
          label: "Claim decisions awaiting your response",
          detail: "Review the settlement offer and respond.",
          category: "Claims",
          tone: "warning",
        },
        Claim,
        async () => ({
          ...filter,
          status: "DECIDED",
          acceptanceState: "PENDING",
        }),
        "claimNumber status createdAt",
        (row) => ({
          reference: text(row.claimNumber),
          detail: "Review the settlement decision",
          href: `/client/claims/${id(row._id)}`,
          actionLabel: "Review decision",
        }),
      ),
    );
  return queues;
}
