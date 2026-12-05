import { apiUrl } from "@/lib/api";
import { getAccessToken, refreshAccessToken } from "@/lib/auth";

export type ActivityModule = { key: string; label: string };

export type ActivityActor = {
  id: string;
  role: string;
  name: string;
  email: string;
  employeeCode: string;
};

export type ActivityBusinessAccount = {
  id: string;
  accountId: string;
  companyName: string;
};

export type ActivityRow = {
  id: string;
  action: string;
  actionDisplayKey: string;
  actionLabel: string;
  module: string;
  moduleLabel: string;
  entityType: string;
  entityTypeLabel: string;
  entityId: string;
  performedAt: string;
  actor: ActivityActor;
  businessAccount: ActivityBusinessAccount | null;
  metadata: Record<string, unknown>;
  entityReference?: string;
  entityHref?: string;
};

export type ActivityActionMeta = {
  key: string;
  label: string;
  module: string;
};

export type ActivityMeta = {
  modules: ActivityModule[];
  actions: ActivityActionMeta[];
  users: ActivityActor[];
  businessAccounts: ActivityBusinessAccount[];
};

type Pagination = {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
};

export type ActivityQuery = {
  dateFrom?: string;
  dateTo?: string;
  module?: string;
  action?: string;
  performedBy?: string;
  businessAccountId?: string;
  entityType?: string;
  entityId?: string;
  search?: string;
  page?: number;
  limit?: number;
};

async function fetchWithAuth(input: string) {
  const token = getAccessToken() ?? await refreshAccessToken();
  const send = (accessToken: string | null) => fetch(input, {
    headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined
  });

  let response = await send(token);
  if (response.status !== 401) return response;

  const refreshed = await refreshAccessToken();
  if (!refreshed) return response;
  response = await send(refreshed);
  return response;
}

async function parse<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => null) as { success?: boolean; message?: string } | null;
  if (!response.ok || !data?.success) {
    throw new Error(data?.message || "Activity could not be loaded.");
  }
  return data as T;
}

/** The query a table and its export share, so a download has the same filters. */
export function activitySearchParams(query: ActivityQuery): URLSearchParams {
  const params = new URLSearchParams();
  for (const key of [
    "dateFrom",
    "dateTo",
    "module",
    "action",
    "performedBy",
    "businessAccountId",
    "entityType",
    "entityId",
    "search"
  ] as const) {
    const value = query[key]?.trim();
    if (value) params.set(key, value);
  }
  if (query.page) params.set("page", String(query.page));
  if (query.limit) params.set("limit", String(query.limit));
  return params;
}

export async function listActivity(query: ActivityQuery) {
  const params = activitySearchParams(query);
  const response = await fetchWithAuth(apiUrl(`/api/v1/activity?${params.toString()}`));
  return parse<{
    success: true;
    activities: ActivityRow[];
    pagination: Pagination;
    filters: { modules: ActivityModule[] };
  }>(response);
}

export async function getActivityMeta() {
  const response = await fetchWithAuth(apiUrl("/api/v1/activity/meta"));
  return parse<ActivityMeta & { success: true }>(response);
}

export const ACTIVITY_PATH = "/api/v1/activity";
