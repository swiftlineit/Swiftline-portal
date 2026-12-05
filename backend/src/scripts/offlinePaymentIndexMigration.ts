import mongoose from "mongoose";
import { BranchPaymentQr } from "../models/branchPaymentQr.model.js";
import { ShipmentQrPayment } from "../models/shipmentQrPayment.model.js";
import { ShipmentRefundPayout } from "../models/shipmentRefundPayout.model.js";
import {
  indexKeyEquals,
  indexSatisfiesPlan,
  type ExistingIndexShape,
  type PlannedIndexShape
} from "./tenantMigrationIndexHelpers.js";

export type OfflinePaymentIndexPlan = PlannedIndexShape & { collection: string };

function plansForModel<T>(model: mongoose.Model<T>): OfflinePaymentIndexPlan[] {
  return (model.schema.indexes() as Array<[Record<string, number>, mongoose.IndexOptions]>).map(([key, options]) => ({
    collection: model.collection.collectionName,
    key,
    options: {
      name: options.name ?? Object.entries(key).map(([field, direction]) => `${field}_${direction}`).join("_"),
      unique: options.unique,
      partialFilterExpression: options.partialFilterExpression as Record<string, unknown> | undefined
    }
  }));
}

export const offlinePaymentIndexPlans: OfflinePaymentIndexPlan[] = [
  ...plansForModel(ShipmentQrPayment),
  ...plansForModel(ShipmentRefundPayout),
  ...plansForModel(BranchPaymentQr)
];

export function duplicateUniqueIndexPipeline(plan: OfflinePaymentIndexPlan): mongoose.PipelineStage[] {
  const groupedKeys = Object.fromEntries(Object.keys(plan.key).map((field) => [field, `$${field}`]));
  return [
    ...(plan.options.partialFilterExpression
      ? [{ $match: plan.options.partialFilterExpression } as mongoose.PipelineStage]
      : []),
    {
      $group: {
        _id: groupedKeys,
        rows: { $sum: 1 }
      }
    },
    { $match: { rows: { $gt: 1 } } },
    { $limit: 1 }
  ];
}

export function findMissingOfflinePaymentIndexes(indexes: ExistingIndexShape[], plans: OfflinePaymentIndexPlan[]) {
  return plans.filter((plan) => !indexes.some((index) => indexSatisfiesPlan(index, plan)));
}

export function findConflictingOfflinePaymentIndexes(indexes: ExistingIndexShape[], plans: OfflinePaymentIndexPlan[]) {
  return plans.flatMap((plan) => indexes
    .filter((index) => {
      const sameName = Boolean(plan.options.name) && index.name === plan.options.name;
      const sameKey = Boolean(index.key) && indexKeyEquals(index.key!, plan.key);
      return (sameName || sameKey) && !indexSatisfiesPlan(index, plan);
    })
    .map((index) => ({ plan, index }))
  );
}

export function findOfflinePaymentIndexNameCollisions(indexes: ExistingIndexShape[], plans: OfflinePaymentIndexPlan[]) {
  return plans.flatMap((plan) => indexes
    .filter((index) => index.name === plan.options.name && (!index.key || !indexKeyEquals(index.key, plan.key)))
    .map((index) => ({ plan, index }))
  );
}

export function isLegacyQrAttemptIndex(index: { unique?: unknown; key?: unknown }) {
  const key = index.key as Record<string, number> | undefined;
  if (index.unique !== true || !key) return false;
  return "shipmentDraftId" in key
    && ("isActive" in key || "attemptNumber" in key)
    && !("targetKey" in key);
}
