import { apiUrl } from "@/lib/api";
import { getAccessToken, readJsonSafely, refreshAccessToken } from "@/lib/auth";

export type ActionScope = { businessAccountId: string; branchId?: string };
export type ActionTask = {
  id: string; label: string; detail: string; category: string;
  tone: "critical" | "warning" | "info"; count: number; href: string;
};
export type ActionSummary = { tasks: ActionTask[]; unavailable: string[]; generatedAt: string };
export type ActionQueue = {
  queue: Omit<ActionTask, "count" | "href">;
  records: { id: string; reference: string; detail: string; accountName?: string; status: string; href: string; actionLabel: string; at: string | null }[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
};

export function actionScopeQuery(scope?: ActionScope) {
  const query = new URLSearchParams();
  if (scope) {
    query.set("businessAccountId", scope.businessAccountId);
    if (scope.branchId) query.set("branchId", scope.branchId);
  }
  return query;
}

export async function getDashboardActions<T extends ActionSummary | ActionQueue>(input: { scope?: ActionScope; taskId?: string; page?: number; signal?: AbortSignal } = {}): Promise<T> {
  const query = actionScopeQuery(input.scope);
  if (input.page) query.set("page", String(input.page));
  const url = apiUrl(`/api/v1/dashboard-actions${input.taskId ? `/${encodeURIComponent(input.taskId)}` : ""}?${query}`);
  let token = getAccessToken() ?? await refreshAccessToken();
  const request = () => fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {}, cache: "no-store", signal: input.signal });
  let response = await request();
  if (response.status === 401) {
    token = await refreshAccessToken();
    if (token) response = await request();
  }
  const data = await readJsonSafely(response) as T & { success?: boolean; message?: string } | null;
  if (!response.ok || !data?.success) throw new Error(data?.message || "Action queues could not be loaded. Please refresh.");
  return data;
}
