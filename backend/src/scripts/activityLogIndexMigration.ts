import mongoose from "mongoose";
import { AuditLog } from "../models/auditLog.model.js";
import {
  indexKeyEquals,
  indexSatisfiesPlan,
  type ExistingIndexShape,
  type PlannedIndexShape
} from "./tenantMigrationIndexHelpers.js";

export type ActivityLogIndexPlan = PlannedIndexShape & { collection: string };

export const activityLogIndexPlans: ActivityLogIndexPlan[] = (AuditLog.schema.indexes() as Array<[Record<string, number>, mongoose.IndexOptions]>)
  .map(([key, options]) => ({
    collection: AuditLog.collection.collectionName,
    key,
    options: {
      name: options.name ?? Object.entries(key).map(([field, direction]) => `${field}_${direction}`).join("_"),
      unique: options.unique,
      partialFilterExpression: options.partialFilterExpression as Record<string, unknown> | undefined
    }
  }));

export function findMissingActivityLogIndexes(indexes: ExistingIndexShape[]) {
  return activityLogIndexPlans.filter((plan) => !indexes.some((index) => indexSatisfiesPlan(index, plan)));
}

export function findConflictingActivityLogIndexes(indexes: ExistingIndexShape[]) {
  return activityLogIndexPlans.flatMap((plan) => indexes
    .filter((index) => {
      const sameName = index.name === plan.options.name;
      const sameKey = Boolean(index.key) && indexKeyEquals(index.key!, plan.key);
      return (sameName || sameKey) && !indexSatisfiesPlan(index, plan);
    })
    .map((index) => ({ plan, index }))
  );
}

export function findActivityLogIndexNameCollisions(indexes: ExistingIndexShape[]) {
  return activityLogIndexPlans.flatMap((plan) => indexes
    .filter((index) => index.name === plan.options.name && (!index.key || !indexKeyEquals(index.key, plan.key)))
    .map((index) => ({ plan, index }))
  );
}
