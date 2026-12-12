import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  buildSalesCsv,
  calculateSalesMetrics,
  isSalesDate,
  isSalesMonth,
  latestCorrectionsByEntry,
  roundAchievementPercent,
  salesMonthRange
} from "../services/salesControl.service.js";
import {
  activityModuleFilter,
  activityModules,
  auditActionModule
} from "../services/audit/auditActionCatalog.js";

describe("sales control calculations", () => {
  test("calculates the reference example in paise", () => {
    const metrics = calculateSalesMetrics(4, 500_000, {
      targetBoxes: 500,
      marginPerBoxMinor: 20_000
    });

    assert.equal(metrics.achievementPercent, 0.8);
    assert.equal(metrics.remainingBoxes, 496);
    assert.equal(metrics.contributionTargetMinor, 10_000_000);
    assert.equal(metrics.estimatedContributionMinor, 80_000);
  });

  test("leaves target-dependent metrics unset until a target exists", () => {
    const metrics = calculateSalesMetrics(4, 500_000, null);

    assert.equal(metrics.boxesReceived, 4);
    assert.equal(metrics.paymentReceivedMinor, 500_000);
    assert.equal(metrics.targetBoxes, null);
    assert.equal(metrics.achievementPercent, null);
    assert.equal(metrics.remainingBoxes, null);
    assert.equal(metrics.estimatedContributionMinor, null);
    assert.equal(metrics.recordedMarginMinor, null);
    assert.equal(metrics.marginVarianceMinor, null);
  });

  test("keeps employee-recorded margin separate from admin-margin estimate", () => {
    const metrics = calculateSalesMetrics(
      4,
      500_000,
      { targetBoxes: 500, marginPerBoxMinor: 20_000 },
      {
        recordedMarginMinor: 100_000,
        recordedMarginEntriesCount: 1,
        missingMarginEntriesCount: 0
      }
    );

    assert.equal(metrics.estimatedContributionMinor, 80_000);
    assert.equal(metrics.recordedMarginMinor, 100_000);
    assert.equal(metrics.marginVarianceMinor, 20_000);
    assert.equal(metrics.recordedMarginEntriesCount, 1);
    assert.equal(metrics.missingMarginEntriesCount, 0);
  });

  test("retains recorded margin when no admin target exists", () => {
    const metrics = calculateSalesMetrics(2, 250_000, null, {
      recordedMarginMinor: 30_000,
      recordedMarginEntriesCount: 1,
      missingMarginEntriesCount: 1
    });

    assert.equal(metrics.estimatedContributionMinor, null);
    assert.equal(metrics.recordedMarginMinor, 30_000);
    assert.equal(metrics.marginVarianceMinor, null);
    assert.equal(metrics.recordedMarginEntriesCount, 1);
    assert.equal(metrics.missingMarginEntriesCount, 1);
  });

  test("caps remaining boxes at zero but reports achievement above 100 percent", () => {
    const metrics = calculateSalesMetrics(125, 0, {
      targetBoxes: 100,
      marginPerBoxMinor: 12_345
    });

    assert.equal(metrics.achievementPercent, 125);
    assert.equal(metrics.remainingBoxes, 0);
    assert.equal(metrics.estimatedContributionMinor, 1_543_125);
  });

  test("rounds achievement to two decimal places", () => {
    assert.equal(roundAchievementPercent((1 / 3) * 100), 33.33);
    assert.equal(roundAchievementPercent((2 / 3) * 100), 66.67);
  });

  test("uses the latest correction and breaks timestamp ties by id", () => {
    const corrections = [
      { _id: "a", entryId: "entry-1", correctedAt: "2026-08-01T10:00:00.000Z", boxes: 2 },
      { _id: "b", entryId: "entry-1", correctedAt: "2026-08-01T10:00:00.000Z", boxes: 3 },
      { _id: "c", entryId: "entry-2", correctedAt: "2026-08-02T10:00:00.000Z", boxes: 9 },
      { _id: "d", entryId: "entry-1", correctedAt: "2026-07-31T10:00:00.000Z", boxes: 1 }
    ];

    const latest = latestCorrectionsByEntry(corrections);

    assert.equal(latest.get("entry-1")?.boxes, 3);
    assert.equal(latest.get("entry-2")?.boxes, 9);
  });
});

describe("sales control month and CSV helpers", () => {
  test("validates calendar months and dates", () => {
    assert.equal(isSalesMonth("2026-08"), true);
    assert.equal(isSalesMonth("2026-13"), false);
    assert.equal(isSalesDate("2026-02-29"), false);
    assert.equal(isSalesDate("2028-02-29"), true);
  });

  test("builds an inclusive, bounded month range", () => {
    assert.deepEqual(salesMonthRange("2026-11", "2027-02"), [
      "2026-11",
      "2026-12",
      "2027-01",
      "2027-02"
    ]);
    assert.equal(salesMonthRange("2027-01", "2026-12"), null);
  });

  test("escapes CSV cells and exports payments in INR", () => {
    const csv = buildSalesCsv([
      {
        employeeName: "Asha, Rao",
        employeeEmail: "asha@example.com",
        businessDate: "2026-08-11",
        recordedAt: "2026-08-11T10:00:00.000Z",
        clientName: 'Client "One"',
        boxes: 4,
        paymentMinor: 500_000,
        totalMarginMinor: 125_000,
        corrected: true
      },
      {
        employeeName: "Legacy User",
        employeeEmail: "legacy@example.com",
        businessDate: "2026-08-10",
        recordedAt: "2026-08-10T10:00:00.000Z",
        clientName: "Legacy Client",
        boxes: 1,
        paymentMinor: 100_000,
        totalMarginMinor: null,
        corrected: false
      }
    ]);

    assert.match(csv, /"Asha, Rao"/);
    assert.match(csv, /"Client ""One"""/);
    assert.match(csv, /,4,5000\.00,1250\.00,Yes/);
    assert.match(csv, /,1,1000\.00,,No/);
  });
});

describe("sales control audit catalogue", () => {
  test("registers the sales-control activity module and action prefix", () => {
    assert.equal(activityModules.find((module) => module.key === "sales-control")?.label, "Sales control");
    assert.equal(auditActionModule("SALES_TARGET_REVISED"), "sales-control");
    assert.equal(auditActionModule("SALES_ENTRY_CORRECTED"), "sales-control");
    assert.deepEqual(activityModuleFilter("sales-control"), {
      $or: [{ action: { $regex: "^SALES_" } }]
    });
  });
});
