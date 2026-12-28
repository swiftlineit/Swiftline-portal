import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import mongoose from "mongoose";
import type { Request, Response } from "express";
import { getWalletAccount, getWalletVerificationQueue, submitWalletTopUpRequest } from "../controllers/wallet.controller.js";
import { BusinessAccountMember } from "../models/businessAccountMember.model.js";
import { Tenant } from "../models/tenant.model.js";
import { BusinessAccount } from "../models/businessAccount.model.js";
import { BusinessCreditAccount } from "../models/businessCreditAccount.model.js";
import { BranchPaymentQr } from "../models/branchPaymentQr.model.js";
import { Branch } from "../models/branch.model.js";
import { PrepaidAccount } from "../models/prepaidAccount.model.js";
import { PrepaidTransaction } from "../models/prepaidTransaction.model.js";
import { WalletTopUp } from "../models/walletTopUp.model.js";
import { QrPaymentReference } from "../models/qrPaymentReference.model.js";
import { PortalNotification } from "../models/portalNotification.model.js";
import { TenantMembership } from "../models/tenantMembership.model.js";
import { User } from "../models/user.model.js";
import {
  applyOperatorWalletFreshStart,
  inspectOperatorWalletFreshStart,
} from "../scripts/operatorWalletFreshStart.js";
import {
  submitWalletTopUp,
  reviewWalletTopUp,
} from "../services/prepaid/walletTopUp.service.js";
import {
  reserveWallet,
  settleWalletReservation,
  walletSummary,
} from "../services/prepaid/wallet.service.js";
import {
  runWithTenantContext,
  type TenantContext,
} from "../services/tenantScope.service.js";
import { currentWalletPolicyKey } from "../services/prepaid/walletCutoverPolicy.js";
import { closeDueCreditBillingCycles } from "../services/creditBillingCycle.service.js";
import { putObject, deleteObject } from "../services/storage/storage.service.js";

const uri = process.env.PREPAID_OFFLINE_MONGODB_URI;
const database = `sl_operator_wallet_offline_${Date.now()}`;
const qrImageKey = `tests/${database}/branch-qr.png`;
before(async () => {
  if (!uri) return;
  const target = new URL(uri);
  if (
    target.hostname !== "127.0.0.1" ||
    target.pathname !== "/sl_prepaid_offline"
  )
    throw new Error(
      "Operator wallet tests require the disposable offline runner.",
    );
  await mongoose.connect(uri, {
    dbName: database,
    autoIndex: false,
    autoCreate: false,
  });
  for (const model of Object.values(mongoose.models)) {
    await model.createCollection();
    await model.createIndexes();
  }
});
after(async () => {
  if (!uri || mongoose.connection.name !== database) return;
  await deleteObject(qrImageKey);
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test(
  "WALLET operator fresh start, provisional funding and tenant isolation",
  { skip: !uri },
  async () => {
    const operator = await Tenant.create({
      kind: "OPERATOR",
      status: "ACTIVE",
      slug: "wallet-operator",
      companyName: "Operator wallet test",
    });
    const swiftline = await Tenant.create({
      kind: "SWIFTLINE",
      status: "ACTIVE",
      slug: "wallet-swiftline",
      companyName: "Swiftline test",
    });
    const other = await Tenant.create({
      kind: "OPERATOR",
      status: "ACTIVE",
      slug: "wallet-other",
      companyName: "Other operator",
    });
    const actor = new mongoose.Types.ObjectId();
    const staff = new mongoose.Types.ObjectId();
    const swiftlineStaff = new mongoose.Types.ObjectId();
    const accountId = new mongoose.Types.ObjectId();
    const branchId = new mongoose.Types.ObjectId();
    await BusinessAccount.collection.insertOne({
      _id: accountId,
      tenantId: operator._id,
      accountKind: "BUSINESS",
      status: "approved",
      kycReview: { overallStatus: "verified" },
      assignedBranch: branchId,
      company: { companyName: "Operator test customer" },
    } as never);
    await Branch.collection.insertOne({
      _id: branchId,
      tenantId: operator._id,
      status: "ACTIVE",
      name: "Operator branch",
    } as never);
    await User.collection.insertMany([
      {
        _id: staff,
        role: "client",
        userStatus: "active",
        email: "operator-staff@example.test",
      },
      {
        _id: swiftlineStaff,
        role: "admin",
        userStatus: "active",
        email: "swiftline-staff@example.test",
      },
    ] as never);
    await TenantMembership.create({
      tenantId: operator._id,
      userId: staff,
      role: "OPERATOR_ADMIN",
      status: "ACTIVE",
    });
    await runWithTenantContext(
      { tenantId: swiftline._id, kind: "SWIFTLINE" },
      async () => {
        await PrepaidAccount.create({
          businessAccountId: new mongoose.Types.ObjectId(),
          cashBalanceMinor: 34500,
          walletPolicyVersion: 1,
        });
      },
    );
    const swiftlineBefore = await PrepaidAccount.collection
      .find({ tenantId: swiftline._id })
      .toArray();
    await runWithTenantContext(
      { tenantId: operator._id, kind: "OPERATOR" },
      async () => {
        await BusinessCreditAccount.create({
          businessAccountId: accountId,
          status: "ACTIVE",
          approvedCreditLimitMinor: 100000,
          unbilledCreditMinor: 10000,
          customerAdvanceBalanceMinor: 2500,
        });
      },
    );
    const audit = await inspectOperatorWalletFreshStart(operator._id);
    assert.deepEqual(audit.blockers, []);
    const launch = {
      tenantId: operator._id,
      actorId: actor,
      writersPaused: true as const,
      testBalancesConfirmed: true as const,
      changeId: "offline-operator-launch",
      backupReference: "disposable-test-database",
    };
    assert.equal((await applyOperatorWalletFreshStart(launch))!.reused, false);
    const activated = await Tenant.findById(operator._id).lean().exec();
    const context: TenantContext = {
      tenantId: operator._id,
      kind: "OPERATOR",
      operatorPayments: activated!.operatorPayments,
    };
    await putObject({ key: qrImageKey, body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9WQAAAAASUVORK5CYII=", "base64"), contentType: "image/png" });
    const qr = await runWithTenantContext(context, () =>
      BranchPaymentQr.create({
        branchId,
        slot: "PRIMARY",
        payeeName: "Operator bank",
        upiId: "operator@bank",
        version: 1,
        image: { storageKey: qrImageKey, mimeType: "image/png" },
      }),
    );

    await runWithTenantContext(context, async () => {
      await BusinessAccountMember.collection.insertOne({
        tenantId: operator._id,
        businessAccount: accountId,
        user: actor,
        role: "account_owner",
        status: "active",
        assignedBranches: [],
      } as never);
      const request = {
        params: { businessAccountId: String(accountId) },
        query: {},
        user: { _id: actor, role: "client" },
        header: () => "offline-topup-one",
      } as unknown as Request;
      let responseStatus = 200;
      let responseBody: any;
      const response = {
        setHeader() {},
        status(code: number) { responseStatus = code; return this; },
        json(body: unknown) { responseBody = body; return this; },
      } as unknown as Response;
      await getWalletAccount(request, response);
      assert.equal(responseStatus, 200);
      assert.equal(responseBody.wallet.topUpsEnabled, true);
      assert.equal(responseBody.wallet.topUpUnavailableReason, null);
      assert.equal((await walletSummary(accountId)).availableMinor, 0);
      assert.equal(
        (await BusinessCreditAccount.findOne({ businessAccountId: accountId })
          .lean()
          .exec())!.status,
        "CLOSED",
      );
      assert.deepEqual(
        await closeDueCreditBillingCycles({
          businessAccountId: accountId,
          createdBy: actor,
        }),
        { closed: 0, statements: [] },
      );
      const input = {
        businessAccountId: accountId,
        branchId,
        qrAccountId: qr._id,
        qrVersion: qr.version,
        amountMinor: 10000,
        utr: "OPERATOR-UTR-001",
        actor,
        idempotencyKey: "offline-topup-one",
      };
      request.body = { amountMinor: input.amountMinor, qrAccountId: String(qr._id), qrVersion: qr.version, utr: input.utr };
      await BusinessAccount.collection.updateOne({ _id: accountId, tenantId: operator._id }, { $set: { status: "suspended" } });
      await submitWalletTopUpRequest(request, response);
      assert.equal(responseStatus, 403);
      assert.equal(await WalletTopUp.countDocuments({ businessAccountId: accountId }), 0);
      await BusinessAccount.collection.updateOne({ _id: accountId, tenantId: operator._id }, { $set: { status: "approved" } });
      responseStatus = 200;
      await submitWalletTopUpRequest(request, response);
      assert.equal(responseStatus, 201);
      const first = await WalletTopUp.findOne({ businessAccountId: accountId });
      assert.ok(first);
      assert.equal((await walletSummary(accountId)).availableMinor, 10000);
      assert.equal(
        String((await submitWalletTopUp(input))._id),
        String(first!._id),
      );
      assert.equal(
        await WalletTopUp.countDocuments({ businessAccountId: accountId }),
        1,
      );
      assert.equal(first!.walletLaunchKey, currentWalletPolicyKey());
      assert.equal(
        await PortalNotification.countDocuments({
          recipientUserId: swiftlineStaff,
        }),
        0,
      );
      assert.equal(
        await PortalNotification.countDocuments({ recipientUserId: staff }),
        1,
      );
      await reviewWalletTopUp({
        id: first!._id,
        actor: staff,
        branchIds: null,
        decision: "APPROVE",
      });
      await reviewWalletTopUp({
        id: first!._id,
        actor: staff,
        branchIds: null,
        decision: "APPROVE",
      });
      assert.equal((await walletSummary(accountId)).availableMinor, 10000);
      responseStatus = 200;
      await getWalletVerificationQueue({ query: { status: "ALL" }, user: { _id: staff, role: "admin" } } as unknown as Request, response);
      assert.equal(responseStatus, 200);
      assert.equal(responseBody.total, 1);
      assert.equal(responseBody.topUps[0].status, "APPROVED");
      await assert.rejects(
        submitWalletTopUp({
          ...input,
          idempotencyKey: "reused-bank-reference",
        }),
        /already|duplicate|E11000/i,
      );
      await assert.rejects(
        submitWalletTopUp({
          ...input,
          utr: "OPERATOR-UTR-STALE",
          idempotencyKey: "stale-qr",
          qrVersion: 0,
        }),
        /no longer available|Refresh/i,
      );

      const session = await mongoose.startSession();
      try {
        let reservationId: mongoose.Types.ObjectId | undefined;
        await session.withTransaction(async () => {
          const reservation = await reserveWallet({
            businessAccountId: accountId,
            branchId,
            shipmentDraftId: new mongoose.Types.ObjectId(),
            amountMinor: 3000,
            actor,
            session,
          });
          reservationId = reservation._id;
        });
        assert.equal((await walletSummary(accountId)).heldMinor, 3000);
        await session.withTransaction(async () => {
          await settleWalletReservation(
            reservationId!,
            "RELEASE",
            actor,
            session,
          );
        });
        assert.equal((await walletSummary(accountId)).availableMinor, 10000);
      } finally {
        await session.endSession();
      }
      const rejected = await submitWalletTopUp({
        ...input,
        utr: "OPERATOR-UTR-REJECT",
        idempotencyKey: "offline-rejected",
        amountMinor: 2500,
      });
      assert.equal((await walletSummary(accountId)).availableMinor, 12500);
      await reviewWalletTopUp({
        id: rejected!._id,
        actor: staff,
        branchIds: null,
        decision: "REJECT",
        rejectionReason: "No matching bank receipt",
      });
      assert.equal((await walletSummary(accountId)).availableMinor, 10000);
      assert.equal(
        await QrPaymentReference.countDocuments({
          normalizedReference: "OPERATORUTRREJECT",
        }),
        0,
      );
      assert.ok(
        (await PrepaidTransaction.countDocuments({
          businessAccountId: accountId,
        })) > 0,
      );
    });
    assert.equal((await applyOperatorWalletFreshStart(launch))!.reused, true);
    await runWithTenantContext(context, async () =>
      assert.equal((await walletSummary(accountId)).availableMinor, 10000),
    );
    await runWithTenantContext(
      { tenantId: other._id, kind: "OPERATOR" },
      async () => {
        assert.equal(
          await WalletTopUp.countDocuments({ businessAccountId: accountId }),
          0,
        );
        assert.equal(
          await PrepaidAccount.findOne({ businessAccountId: accountId })
            .lean()
            .exec(),
          null,
        );
      },
    );
    assert.deepEqual(
      await PrepaidAccount.collection
        .find({ tenantId: swiftline._id })
        .toArray(),
      swiftlineBefore,
    );
    await assert.rejects(
      applyOperatorWalletFreshStart({ ...launch, tenantId: swiftline._id }),
      /not an operator/i,
    );
  },
);
