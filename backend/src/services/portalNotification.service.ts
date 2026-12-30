import mongoose from "mongoose";
import { BusinessAccountMember, type BusinessAccountMemberRole } from "../models/businessAccountMember.model.js";
import { BusinessCreditAccount } from "../models/businessCreditAccount.model.js";
import { CreditBillingStatement } from "../models/creditBillingStatement.model.js";
import { PortalNotification, type PortalNotificationType } from "../models/portalNotification.model.js";
import { TenantMembership } from "../models/tenantMembership.model.js";
import { Tenant } from "../models/tenant.model.js";
import { User } from "../models/user.model.js";
import { getCreditBalances } from "./creditAccount.service.js";
import { getCreditRestrictionState } from "./creditOverdue.service.js";
import { formatIndiaDate } from "../utils/dateFormat.js";
import type { IEmailAttachmentRef } from "../models/emailOutbox.model.js";
import { enqueueEmails, resolveUserRecipients, type EmailRecipient } from "./email/enqueue.js";
import { getTenantContext } from "./tenantScope.service.js";
import { securityLockedClientAccountIds } from "./businessAccountSuspension.service.js";

/**
 * Optional per-event email shaping. Without it a notification still emails,
 * rendered from its own title/message/href by the generic template. Supply this
 * only when the email needs to say more than the in-app card does.
 */
type NotificationEmailOptions = {
  /** Limit email to these members while preserving the in-app audience. */
  recipientUserIds?: mongoose.Types.ObjectId[];
  templateKey?: string;
  subject?: string;
  payload?: Record<string, unknown>;
  attachmentRefs?: IEmailAttachmentRef[];
  /**
   * Addresses with no portal user behind them- a shared operations inbox, for
   * example. They receive the email but get no in-app notification.
   */
  extraRecipients?: EmailRecipient[];
};

type NotificationInput = {
  type: PortalNotificationType;
  title: string;
  message: string;
  href: string;
  idempotencyKey: string;
  businessAccountId?: mongoose.Types.ObjectId | null;
  metadata?: Record<string, unknown>;
  email?: NotificationEmailOptions;
};

async function insertNotifications(
  recipientUserIds: mongoose.Types.ObjectId[],
  input: NotificationInput,
  session?: mongoose.ClientSession
) {
  const tenantContext = getTenantContext();
  if (tenantContext?.kind === "OPERATOR") {
    const tenant = await Tenant.findOne({ _id: tenantContext.tenantId, kind: "OPERATOR", status: "ACTIVE" }).select("slug").session(session ?? null).lean().exec();
    if (!tenant) return;
    if (/^\/(client\/payments|dashboard\/payments)(\/|\?|$)/.test(input.href)) {
      input = { ...input, href: `/portal/${encodeURIComponent(tenant.slug)}/payments` };
    }
  }

  const uniqueRecipients = [...new Map(recipientUserIds.map((id) => [String(id), id])).values()];
  const operations = uniqueRecipients.map((recipientUserId) => ({
    updateOne: {
      filter: { idempotencyKey: `${input.idempotencyKey}:${String(recipientUserId)}` },
      update: {
        $setOnInsert: {
          recipientUserId,
          businessAccountId: input.businessAccountId ?? null,
          type: input.type,
          title: input.title,
          message: input.message,
          href: input.href,
          idempotencyKey: `${input.idempotencyKey}:${String(recipientUserId)}`,
          metadata: input.metadata ?? {},
          readAt: null,
          createdAt: new Date()
        }
      },
      upsert: true
    }
  }));

  if (operations.length) {
    await PortalNotification.bulkWrite(operations, { ordered: false, session });
  }

  // Email is a delivery channel on the notification, not a parallel system: one
  // audience resolution feeds both. Every notify* helper therefore emails too,
  // for whichever types the email catalogue enables.
  try {
    const recipients = [
      ...await resolveUserRecipients(input.email?.recipientUserIds ?? uniqueRecipients, session),
      ...(input.email?.extraRecipients ?? [])
    ];
    await enqueueEmails({
      notificationType: input.type,
      idempotencyKey: input.idempotencyKey,
      recipients,
      businessAccountId: input.businessAccountId ?? null,
      subject: input.email?.subject ?? input.title,
      templateKey: input.email?.templateKey,
      payload: {
        title: input.title,
        message: input.message,
        href: input.href,
        ...(input.metadata ?? {}),
        ...(input.email?.payload ?? {})
      },
      attachmentRefs: input.email?.attachmentRefs ?? []
    }, session);
  } catch (error) {
    // The in-app notification is already written and is the source of truth.
    // A queueing failure must not roll back the caller's domain transaction.
    console.error("Notification email could not be queued.", {
      type: input.type,
      idempotencyKey: input.idempotencyKey,
      message: error instanceof Error ? error.message : "Unknown error"
    });
  }
}

export async function notifyPortalUsers(
  recipientUserIds: mongoose.Types.ObjectId[],
  input: NotificationInput,
  session?: mongoose.ClientSession
) {
  await insertNotifications(recipientUserIds, input, session);
}

async function notifyBusinessMembersWithRole(
  businessAccountId: mongoose.Types.ObjectId,
  roles: BusinessAccountMemberRole[],
  input: NotificationInput,
  session?: mongoose.ClientSession
) {
  const members = await BusinessAccountMember.find({
    businessAccount: businessAccountId,
    status: "active",
    role: { $in: roles }
  }).select("user").session(session ?? null).lean().exec();

  await insertNotifications(
    members.map((member) => member.user),
    { ...input, businessAccountId },
    session
  );
}

export async function notifyBusinessFinancialMembers(
  businessAccountId: mongoose.Types.ObjectId,
  input: NotificationInput,
  session?: mongoose.ClientSession
) {
  await notifyBusinessMembersWithRole(
    businessAccountId,
    ["account_owner", "account_admin", "finance"],
    input,
    session
  );
}

export async function notifyBusinessQuoteMembers(
  businessAccountId: mongoose.Types.ObjectId,
  input: NotificationInput,
  session?: mongoose.ClientSession
) {
  await notifyBusinessMembersWithRole(
    businessAccountId,
    ["account_owner", "account_admin", "operations", "finance"],
    input,
    session
  );
}

// Account lifecycle news (approval, KYC, suspension) only reaches the members who
// can act on it.
export async function notifyBusinessAccountManagers(
  businessAccountId: mongoose.Types.ObjectId,
  input: NotificationInput,
  session?: mongoose.ClientSession
) {
  await notifyBusinessMembersWithRole(
    businessAccountId,
    ["account_owner", "account_admin"],
    input,
    session
  );
}

// Shipment-level news (amendments, verified charges) reaches the members who book
// and pay for shipments.
export async function notifyBusinessShipmentMembers(
  businessAccountId: mongoose.Types.ObjectId,
  input: NotificationInput,
  session?: mongoose.ClientSession
) {
  await notifyBusinessMembersWithRole(
    businessAccountId,
    ["account_owner", "account_admin", "operations", "finance"],
    input,
    session
  );
}

export async function notifyActiveAdmins(input: NotificationInput, session?: mongoose.ClientSession) {
  const admins = await User.find({ role: "admin", userStatus: "active" })
    .select("_id")
    .session(session ?? null)
    .lean()
    .exec();
  await insertNotifications(admins.map((admin) => admin._id), input, session);
}

/** Retired Swiftline credit requests may only notify the global admin audience. */
export async function notifyCreditFacilityReviewers(input: NotificationInput, session?: mongoose.ClientSession) {
  const tenantContext = getTenantContext();
  if (!tenantContext) throw new Error("Credit review notifications require an explicit tenant context.");
  if (tenantContext.kind !== "SWIFTLINE") throw new Error("Credit review notifications are not available in operator workspaces.");
  await notifyActiveAdmins(input, session);
}

/** Local business-account review notices must reach only the owning operator admins. */
export async function notifyOperatorAccountReviewers(input: NotificationInput, session?: mongoose.ClientSession) {
  const tenantContext = getTenantContext();
  if (!tenantContext || tenantContext.kind !== "OPERATOR") {
    throw new Error("Operator account review notifications require an operator context.");
  }
  const memberships = await TenantMembership.find({
    tenantId: tenantContext.tenantId,
    role: "OPERATOR_ADMIN",
    status: "ACTIVE"
  }).select("userId").session(session ?? null).lean().exec();
  await insertNotifications(memberships.map((membership) => membership.userId), input, session);
}

/** Cancellation requests are reviewed by the owning operator's staff team. */
export async function notifyOperatorShipmentCancellationReviewers(
  input: Omit<NotificationInput, "href">,
  session?: mongoose.ClientSession
) {
  const tenantContext = getTenantContext();
  if (!tenantContext || tenantContext.kind !== "OPERATOR") {
    throw new Error("Operator cancellation notifications require an operator context.");
  }

  const [tenant, memberships] = await Promise.all([
    Tenant.findById(tenantContext.tenantId).select("slug").lean().exec(),
    TenantMembership.find({
      tenantId: tenantContext.tenantId,
      role: { $in: ["OPERATOR_ADMIN", "OPERATIONS", "FINANCE"] },
      status: "ACTIVE"
    }).select("userId").session(session ?? null).lean().exec()
  ]);
  if (!tenant?.slug) throw new Error("The operator cancellation notification has no tenant slug.");

  const cancellationId = typeof input.metadata?.cancellationId === "string"
    ? input.metadata.cancellationId
    : "";
  const href = `/portal/${encodeURIComponent(tenant.slug)}/cancellations`
    + (cancellationId ? `#cancellation-${encodeURIComponent(cancellationId)}` : "");
  await notifyPortalUsers(memberships.map((membership) => membership.userId), { ...input, href }, session);
}

/** Client amendments are reviewed by the owning operator's admin and operations staff. */
export async function notifyOperatorShipmentAmendmentReviewers(
  input: Omit<NotificationInput, "href">,
  session?: mongoose.ClientSession
) {
  const tenantContext = getTenantContext();
  if (!tenantContext || tenantContext.kind !== "OPERATOR") {
    throw new Error("Operator amendment notifications require an operator context.");
  }

  const [tenant, memberships] = await Promise.all([
    Tenant.findById(tenantContext.tenantId).select("slug").lean().exec(),
    TenantMembership.find({
      tenantId: tenantContext.tenantId,
      role: { $in: ["OPERATOR_ADMIN", "OPERATIONS"] },
      status: "ACTIVE"
    }).select("userId").session(session ?? null).lean().exec()
  ]);
  if (!tenant?.slug) throw new Error("The operator amendment notification has no tenant slug.");

  const amendmentId = typeof input.metadata?.amendmentId === "string"
    ? input.metadata.amendmentId
    : "";
  const href = `/portal/${encodeURIComponent(tenant.slug)}/amendments`
    + (amendmentId ? `#amendment-${encodeURIComponent(amendmentId)}` : "");
  await notifyPortalUsers(memberships.map((membership) => membership.userId), { ...input, href }, session);
}

/** Credit drift is visible to Swiftline admins or the owning operator's finance team. */
export async function notifyCreditReconciliationAdmins(input: NotificationInput, session?: mongoose.ClientSession) {
  const tenantContext = getTenantContext();
  if (!tenantContext) throw new Error("Credit reconciliation notifications require an explicit tenant context.");
  if (tenantContext.kind === "SWIFTLINE") {
    await notifyActiveAdmins(input, session);
    return;
  }

  const memberships = await TenantMembership.find({
    tenantId: tenantContext.tenantId,
    status: "ACTIVE",
    role: { $in: ["OPERATOR_ADMIN", "FINANCE"] }
  })
    .select("userId")
    .session(session ?? null)
    .lean()
    .exec();

  await insertNotifications(memberships.map((membership) => membership.userId), input, session);
}

// Shipment floor news reaches the people who work the shipments, not just the
// admins: booking, label and exception events are operations' job first.
export async function notifyOperationsStaff(input: NotificationInput, session?: mongoose.ClientSession) {
  const staff = await User.find({ role: { $in: ["admin", "operations"] }, userStatus: "active" })
    .select("_id")
    .session(session ?? null)
    .lean()
    .exec();
  await insertNotifications(staff.map((member) => member._id), input, session);
}

/**
 * Flight control is branch-owned. Admins see every branch; operations staff
 * only see flights for branches assigned to them. Keeping this audience
 * resolution here prevents each flight workflow and scheduled sweep from
 * accidentally broadcasting an internal exception across the company.
 */
export async function notifyFlightOperationsStaff(
  branchId: mongoose.Types.ObjectId,
  input: NotificationInput,
  session?: mongoose.ClientSession
) {
  const staff = await User.find({
    userStatus: "active",
    $or: [
      { role: "admin" },
      { role: "operations", assignedBranches: branchId }
    ]
  })
    .select("_id")
    .session(session ?? null)
    .lean()
    .exec();
  await insertNotifications(staff.map((member) => member._id), input, session);
}

/** Branch-owned operational events such as public bookings and payment holds. */
export async function notifyBranchOperationsStaff(
  branchId: mongoose.Types.ObjectId,
  input: NotificationInput,
  session?: mongoose.ClientSession
) {
  const context = getTenantContext();
  if (context?.kind !== "OPERATOR") return notifyFlightOperationsStaff(branchId, input, session);
  const tenant = await Tenant.findOne({ _id: context.tenantId, kind: "OPERATOR", status: "ACTIVE" }).select("slug").session(session ?? null).lean().exec();
  const members = await TenantMembership.find({
    tenantId: context.tenantId,
    status: "ACTIVE",
    $or: [{ role: "OPERATOR_ADMIN" }, { role: "OPERATIONS", assignedBranches: branchId }],
  }).select("userId").session(session ?? null).lean().exec();
  if (!tenant) return;
  await insertNotifications(members.map((member) => member.userId), {
    ...input,
    href: `/portal/${encodeURIComponent(tenant.slug)}/payments`,
  }, session);
}

/**
 * Pickup requests reach all active admins and Operations users assigned to
 * this branch, through both in-app notifications and email.
 */
export async function notifyAssignedPickupBranchStaff(
  branchId: mongoose.Types.ObjectId,
  input: NotificationInput,
  session?: mongoose.ClientSession
) {
  const staff = await User.find({
    userStatus: "active",
    $or: [{ role: "admin" }, { role: "operations", assignedBranches: branchId }]
  })
    .select("_id")
    .session(session ?? null)
    .lean()
    .exec();
  const pickupId = String(input.metadata?.pickupRequestId ?? "");
  await insertNotifications(staff.map((member) => member._id), {
    ...input,
    ...(mongoose.Types.ObjectId.isValid(pickupId) ? { href: `/dashboard/pickups?pickupId=${pickupId}#pickup-action` } : {}),
  }, session);
}

export function serializePortalNotification(notification: InstanceType<typeof PortalNotification>) {
  return {
    id: String(notification._id),
    businessAccountId: notification.businessAccountId ? String(notification.businessAccountId) : null,
    type: notification.type,
    title: notification.title,
    message: notification.message,
    href: notification.href,
    readAt: notification.readAt ?? null,
    createdAt: notification.createdAt
  };
}

export async function listPortalNotifications(recipientUserId: mongoose.Types.ObjectId) {
  const lockedAccountIds = await securityLockedClientAccountIds(recipientUserId);
  const visibleFilter = lockedAccountIds.length ? { businessAccountId: { $nin: lockedAccountIds } } : {};
  const notifications = await PortalNotification.find({ recipientUserId, ...visibleFilter })
    .sort({ createdAt: -1 })
    .limit(100)
    .exec();
  const unreadCount = await PortalNotification.countDocuments({ recipientUserId, readAt: null, ...visibleFilter });
  return { notifications: notifications.map(serializePortalNotification), unreadCount };
}

export async function markPortalNotificationRead(
  recipientUserId: mongoose.Types.ObjectId,
  notificationId: mongoose.Types.ObjectId
) {
  const lockedAccountIds = await securityLockedClientAccountIds(recipientUserId);
  return PortalNotification.findOneAndUpdate(
    { _id: notificationId, recipientUserId, ...(lockedAccountIds.length ? { businessAccountId: { $nin: lockedAccountIds } } : {}) },
    { $set: { readAt: new Date() } },
    { returnDocument: "after", runValidators: true }
  ).exec();
}

export async function markAllPortalNotificationsRead(recipientUserId: mongoose.Types.ObjectId) {
  const lockedAccountIds = await securityLockedClientAccountIds(recipientUserId);
  await PortalNotification.updateMany(
    { recipientUserId, readAt: null, ...(lockedAccountIds.length ? { businessAccountId: { $nin: lockedAccountIds } } : {}) },
    { $set: { readAt: new Date() } }
  ).exec();
}

export async function refreshCreditNotificationsForUser(recipientUserId: mongoose.Types.ObjectId) {
  const memberships = await BusinessAccountMember.find({
    user: recipientUserId,
    status: "active",
    role: { $in: ["account_owner", "account_admin", "finance"] }
  }).select("businessAccount").lean().exec();
  const now = new Date();
  const dueSoonAt = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000);

  for (const membership of memberships) {
    const account = await BusinessCreditAccount.findOne({ businessAccountId: membership.businessAccount }).exec();
    if (!account) continue;
    const restriction = await getCreditRestrictionState({
      businessAccountId: membership.businessAccount,
      gracePeriodDays: account.gracePeriodDays,
      maxOverdueDays: account.maxOverdueDays,
      now
    });
    const statements = await CreditBillingStatement.find({
      businessAccountId: membership.businessAccount,
      outstandingAmountMinor: { $gt: 0 },
      status: { $in: ["ISSUED", "PARTIALLY_PAID", "OVERDUE"] }
    }).select("statementNumber dueAt status").exec();

    for (const statement of statements) {
      const href = `/client/credit/statements/${String(statement._id)}?businessAccountId=${String(membership.businessAccount)}#statement-payment`;
      if (statement.status === "OVERDUE") {
        await notifyBusinessFinancialMembers(membership.businessAccount, {
          type: "PAYMENT_OVERDUE",
          title: "Credit statement overdue",
          message: `${statement.statementNumber} is overdue. Review the outstanding amount to avoid further restrictions.`,
          href,
          idempotencyKey: `PAYMENT_OVERDUE:${String(statement._id)}`,
          metadata: { statementId: statement._id, restrictionLevel: restriction.level }
        });
      } else if (statement.dueAt >= now && statement.dueAt <= dueSoonAt) {
        await notifyBusinessFinancialMembers(membership.businessAccount, {
          type: "PAYMENT_DUE_SOON",
          title: "Credit statement due soon",
          message: `${statement.statementNumber} is due on ${formatIndiaDate(statement.dueAt)}.`,
          href,
          idempotencyKey: `PAYMENT_DUE_SOON:${String(statement._id)}`,
          metadata: { statementId: statement._id }
        });
      }
    }

    if (account.approvedCreditLimitMinor > 0) {
      const balances = getCreditBalances(account);
      const usedPercent = Math.round((balances.usedCreditMinor / account.approvedCreditLimitMinor) * 100);
      if (usedPercent >= account.creditWarningThresholdPercent) {
        await notifyBusinessFinancialMembers(membership.businessAccount, {
          type: "LOW_BOOKING_CAPACITY",
          title: "Credit capacity running low",
          message: `${usedPercent}% of the approved credit limit is currently used.`,
          href: "/client/credit#credit-summary",
          idempotencyKey: `LOW_BOOKING_CAPACITY:${String(account._id)}:${account.creditWarningThresholdPercent}`,
          metadata: { usedPercent, availableCreditMinor: balances.availableCreditMinor }
        });
      }
    }
  }
}
