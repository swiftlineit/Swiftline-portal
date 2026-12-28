import assert from "node:assert/strict";
import { describe, it } from "node:test";
import mongoose from "mongoose";
import { env } from "../config/env.js";
import {
  currentWalletFlags,
  operatorPaymentsActive,
  operatorWalletPolicyKey,
  walletAccountEligible,
} from "../services/operatorPaymentPolicy.service.js";
import {
  getTenantContext,
  runWithTenantContext,
} from "../services/tenantScope.service.js";
import {
  currentWalletPolicyKey,
  walletFreshStartKey,
} from "../services/prepaid/walletCutoverPolicy.js";
import { walletFreshStartDate } from "../services/prepaid/walletCutover.service.js";

describe("operator prepaid policy boundaries", () => {
  const tenantId = new mongoose.Types.ObjectId();
  const activatedAt = new Date("2026-12-26T00:00:00.000Z");
  const operatorPayments = {
    policyKey: operatorWalletPolicyKey,
    activatedAt,
    topUpsEnabled: true,
    spendingEnabled: true,
  } as const;

  it("preserves Swiftline feature flags and the Swiftline launch key", () => {
    runWithTenantContext({ tenantId, kind: "SWIFTLINE" }, () => {
      assert.equal(operatorPaymentsActive(), false);
      assert.deepEqual(currentWalletFlags(), {
        referenceRegistryReady: env.WALLET_REFERENCE_REGISTRY_READY,
        topUpsEnabled: env.WALLET_TOPUPS_ENABLED,
        spendingEnabled: env.WALLET_SPENDING_ENABLED,
      });
      assert.equal(currentWalletPolicyKey(), walletFreshStartKey);
    });
  });

  it("does not enable an operator from Swiftline flags or tenant kind alone", async () => {
    await runWithTenantContext({ tenantId, kind: "OPERATOR" }, async () => {
      assert.equal(operatorPaymentsActive(), false);
      assert.deepEqual(currentWalletFlags(), {
        referenceRegistryReady: false,
        topUpsEnabled: false,
        spendingEnabled: false,
      });
      assert.equal(await walletFreshStartDate(), null);
    });
  });

  it("uses the authenticated operator launch independently of Swiftline", async () => {
    await runWithTenantContext(
      { tenantId, kind: "OPERATOR", operatorPayments },
      async () => {
        assert.equal(operatorPaymentsActive(), true);
        assert.equal(currentWalletPolicyKey(), operatorWalletPolicyKey);
        assert.equal(await walletFreshStartDate(), activatedAt);
        assert.deepEqual(currentWalletFlags(), {
          referenceRegistryReady: true,
          topUpsEnabled: true,
          spendingEnabled: true,
        });
      },
    );
    assert.equal(getTenantContext(), undefined);
  });

  it("rejects malformed activation and honors independent pause switches", () => {
    runWithTenantContext(
      {
        tenantId,
        kind: "OPERATOR",
        operatorPayments: {
          ...operatorPayments,
          activatedAt: new Date("invalid"),
        },
      },
      () => {
        assert.equal(operatorPaymentsActive(), false);
        assert.equal(currentWalletFlags().referenceRegistryReady, false);
      },
    );
    runWithTenantContext(
      {
        tenantId,
        kind: "OPERATOR",
        operatorPayments: { ...operatorPayments, spendingEnabled: false },
      },
      () => {
        assert.equal(currentWalletFlags().spendingEnabled, false);
        assert.equal(currentWalletFlags().topUpsEnabled, true);
        assert.equal(currentWalletFlags().referenceRegistryReady, true);
      },
    );
  });

  it("does not leak activation across concurrent tenant contexts", async () => {
    await Promise.all([
      runWithTenantContext(
        { tenantId, kind: "OPERATOR", operatorPayments },
        async () => {
          await Promise.resolve();
          assert.equal(currentWalletFlags().spendingEnabled, true);
        },
      ),
      runWithTenantContext(
        { tenantId: new mongoose.Types.ObjectId(), kind: "OPERATOR" },
        async () => {
          await Promise.resolve();
          assert.equal(currentWalletFlags().spendingEnabled, false);
        },
      ),
    ]);
  });

  it("accepts verified operator approvals without changing Swiftline activation rules", () => {
    const approved = { status: "approved", kycReview: { overallStatus: "verified" } };
    runWithTenantContext({ tenantId, kind: "SWIFTLINE" }, () => {
      assert.equal(walletAccountEligible(approved), false);
      assert.equal(walletAccountEligible({ status: "active" }), true);
      assert.equal(walletAccountEligible({ status: "suspended" }), false);
    });
    runWithTenantContext({ tenantId, kind: "OPERATOR", operatorPayments }, () => {
      assert.equal(walletAccountEligible(approved), true);
      assert.equal(walletAccountEligible({ ...approved, status: "active" }), true);
      for (const status of ["draft", "pending_review", "suspended", "rejected"]) {
        assert.equal(walletAccountEligible({ ...approved, status }), false);
      }
      assert.equal(walletAccountEligible({ status: "approved" }), false);
      assert.equal(walletAccountEligible({ ...approved, kycReview: { overallStatus: "under_review" } }), false);
    });
    runWithTenantContext({ tenantId, kind: "OPERATOR" }, () => {
      assert.equal(walletAccountEligible(approved), false);
    });
  });
});
