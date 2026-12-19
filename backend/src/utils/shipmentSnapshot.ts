/** Copy schema values, rather than Mongoose subdocument internals, before merging. */
export function shipmentSnapshotObject<T extends object>(snapshot: T): T {
  const document = snapshot as T & { toObject?: () => T };
  return typeof document.toObject === "function" ? document.toObject() : { ...snapshot };
}
