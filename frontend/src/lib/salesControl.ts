import { apiUrl } from "@/lib/api";
import { getAccessToken, refreshAccessToken } from "@/lib/auth";

export type SalesEmployee = {
  id: string;
  name: string;
  email: string;
  role: string;
  userStatus: string;
  employeeCode: string;
};

export type SalesTarget = {
  targetBoxes: number;
  marginPerBoxMinor: number;
  updatedAt: string;
};

export type SalesMetrics = {
  targetBoxes: number | null;
  marginPerBoxMinor: number | null;
  boxesReceived: number;
  paymentReceivedMinor: number;
  achievementPercent: number | null;
  remainingBoxes: number | null;
  contributionTargetMinor: number | null;
  estimatedContributionMinor: number | null;
  recordedMarginMinor: number | null;
  marginVarianceMinor: number | null;
  recordedMarginEntriesCount: number;
  missingMarginEntriesCount: number;
};

export type SalesEntry = {
  id: string;
  employeeId: string;
  employee: SalesEmployee;
  clientName: string;
  boxes: number;
  paymentMinor: number;
  totalMarginMinor: number | null;
  businessDate: string;
  month: string;
  recordedAt: string;
  corrected: boolean;
  correction: {
    id: string;
    reason: string;
    correctedAt: string;
    correctedBy: SalesEmployee;
  } | null;
};

export type SalesPagination = {
  page: number;
  limit: number;
  total: number;
  pages: number;
};

export type MySalesSummary = {
  month: string;
  employee: SalesEmployee;
  target: SalesTarget | null;
  metrics: SalesMetrics;
  dailyTotals: SalesDailyTotal[];
  entriesCount: number;
};

export type SalesDailyTotal = {
  businessDate: string;
  boxes: number;
  paymentMinor: number;
  recordedMarginMinor: number | null;
  recordedMarginEntriesCount: number;
  missingMarginEntriesCount: number;
  entriesCount: number;
};

export type SalesPerformanceRow = {
  employee: SalesEmployee;
  target: (SalesTarget & { id: string }) | null;
  metrics: SalesMetrics;
  entriesCount: number;
};

export type SalesTotals = {
  boxesReceived: number;
  paymentReceivedMinor: number;
  targetBoxes: number;
  contributionTargetMinor: number;
  estimatedContributionMinor: number;
  recordedMarginMinor: number | null;
  marginVarianceMinor: number | null;
  recordedMarginEntriesCount: number;
  missingMarginEntriesCount: number;
  employeesWithTarget: number;
  employeesWithoutTarget: number;
  achievementPercent: number | null;
  entriesCount: number;
};

export type SalesTargetHistoryItem = {
  id: string;
  employee: SalesEmployee;
  action: string;
  previous: { targetBoxes: number; marginPerBoxMinor: number } | null;
  next: { targetBoxes: number; marginPerBoxMinor: number } | null;
  performedAt: string;
  performedBy: string;
};

export type AdminSalesSummary = {
  month: string;
  employeeId: string | null;
  employees: SalesPerformanceRow[];
  totals: SalesTotals;
  dailyTotals: SalesDailyTotal[];
  targetHistory: SalesTargetHistoryItem[];
  entriesCount: number;
};

export type AdminSalesEmployee = SalesEmployee & { hasTarget: boolean };

export type SalesHistoryMonth = {
  month: string;
  totals: SalesTotals;
  entriesCount: number;
};

export type SalesCorrection = {
  id: string;
  entryId: string;
  employeeId: string;
  clientName: string;
  boxes: number;
  paymentMinor: number;
  totalMarginMinor: number | null;
  reason: string;
  correctedAt: string;
  correctedBy: SalesEmployee;
};

export type SalesCorrectionHistoryItem = {
  id: string;
  entryId: string;
  employee: SalesEmployee;
  businessDate: string;
  original: { clientName: string; boxes: number; paymentMinor: number; totalMarginMinor: number | null };
  corrected: { clientName: string; boxes: number; paymentMinor: number; totalMarginMinor: number | null };
  reason: string;
  correctedAt: string;
  correctedBy: SalesEmployee;
};

type ApiResponse<T> = T & { success: boolean; message?: string };

async function fetchWithAuth(input: string, init: RequestInit = {}) {
  const token = getAccessToken() ?? await refreshAccessToken();
  const response = await fetch(input, {
    ...init,
    headers: {
      ...(init.headers as Record<string, string> | undefined),
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    }
  });
  if (response.status !== 401) return response;

  const refreshed = await refreshAccessToken();
  if (!refreshed) return response;
  return fetch(input, {
    ...init,
    headers: {
      ...(init.headers as Record<string, string> | undefined),
      Authorization: `Bearer ${refreshed}`
    }
  });
}

async function parseJson<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => null) as ApiResponse<T> | null;
  if (!response.ok || !data?.success) {
    throw new Error(data?.message || "Sales control request failed.");
  }
  return data as T;
}

function jsonInit(method: "POST" | "PUT", body: unknown, idempotencyKey?: string): RequestInit {
  return {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {})
    },
    body: JSON.stringify(body)
  };
}

export async function getMySalesSummary(month: string) {
  const response = await fetchWithAuth(apiUrl(`/api/v1/sales-control/me/summary?month=${encodeURIComponent(month)}`));
  return parseJson<{ month: string } & MySalesSummary>(response);
}

export async function listMySalesEntries(input: {
  month: string;
  page?: number;
  limit?: number;
  client?: string;
}) {
  const params = new URLSearchParams({ month: input.month });
  if (input.page) params.set("page", String(input.page));
  if (input.limit) params.set("limit", String(input.limit));
  if (input.client) params.set("client", input.client);
  const response = await fetchWithAuth(apiUrl(`/api/v1/sales-control/me/entries?${params}`));
  return parseJson<{ entries: SalesEntry[]; pagination: SalesPagination }>(response);
}

export async function createMySalesEntry(
  input: { clientName: string; boxes: number; paymentMinor: number; totalMarginMinor: number },
  idempotencyKey: string
) {
  const response = await fetchWithAuth(
    apiUrl("/api/v1/sales-control/me/entries"),
    jsonInit("POST", input, idempotencyKey)
  );
  return parseJson<{ entry: SalesEntry }>(response);
}

export async function listAdminSalesEmployees(month: string) {
  const response = await fetchWithAuth(
    apiUrl(`/api/v1/sales-control/admin/employees?month=${encodeURIComponent(month)}`)
  );
  return parseJson<{ assignableEmployees: AdminSalesEmployee[]; employees: AdminSalesEmployee[] }>(response);
}

export async function getSalesTarget(employeeId: string, month: string) {
  const response = await fetchWithAuth(
    apiUrl(`/api/v1/sales-control/admin/targets/${encodeURIComponent(employeeId)}?month=${encodeURIComponent(month)}`)
  );
  return parseJson<{ target: (SalesTarget & { id: string; employee: SalesEmployee; month: string }) | null }>(response);
}

export async function saveSalesTarget(
  employeeId: string,
  input: { month: string; targetBoxes: number; marginPerBoxMinor: number }
) {
  const response = await fetchWithAuth(
    apiUrl(`/api/v1/sales-control/admin/targets/${encodeURIComponent(employeeId)}`),
    jsonInit("PUT", input)
  );
  return parseJson<{ target: (SalesTarget & { id: string; employee: SalesEmployee; month: string }) | null; message?: string }>(response);
}

export async function getAdminSalesSummary(month: string, employeeId?: string) {
  const params = new URLSearchParams({ month });
  if (employeeId) params.set("employeeId", employeeId);
  const response = await fetchWithAuth(apiUrl(`/api/v1/sales-control/admin/report/summary?${params}`));
  return parseJson<AdminSalesSummary>(response);
}

export async function listAdminSalesEntries(input: {
  month: string;
  employeeId?: string;
  client?: string;
  page?: number;
  limit?: number;
}) {
  const params = new URLSearchParams({ month: input.month });
  if (input.employeeId) params.set("employeeId", input.employeeId);
  if (input.client) params.set("client", input.client);
  if (input.page) params.set("page", String(input.page));
  if (input.limit) params.set("limit", String(input.limit));
  const response = await fetchWithAuth(apiUrl(`/api/v1/sales-control/admin/report/entries?${params}`));
  return parseJson<{ entries: SalesEntry[]; pagination: SalesPagination }>(response);
}

export async function downloadSalesCsv(input: {
  month: string;
  employeeId?: string;
  client?: string;
}) {
  const params = new URLSearchParams({ month: input.month, format: "csv" });
  if (input.employeeId) params.set("employeeId", input.employeeId);
  if (input.client) params.set("client", input.client);
  const response = await fetchWithAuth(apiUrl(`/api/v1/sales-control/admin/report/export?${params}`));
  if (!response.ok) {
    const data = await response.json().catch(() => null) as { message?: string } | null;
    throw new Error(data?.message || "CSV export failed.");
  }
  return response.blob();
}

export async function getSalesTargetHistory(month: string) {
  const response = await fetchWithAuth(
    apiUrl(`/api/v1/sales-control/admin/target-history?month=${encodeURIComponent(month)}`)
  );
  return parseJson<{ history: SalesTargetHistoryItem[] }>(response);
}

export async function getSalesHistory(input: {
  fromMonth: string;
  toMonth: string;
  employeeId?: string;
}) {
  const params = new URLSearchParams({
    fromMonth: input.fromMonth,
    toMonth: input.toMonth
  });
  if (input.employeeId) params.set("employeeId", input.employeeId);
  const response = await fetchWithAuth(apiUrl(`/api/v1/sales-control/admin/history?${params}`));
  return parseJson<{ months: SalesHistoryMonth[] }>(response);
}

export async function getAdminSalesCorrections(month: string, employeeId?: string) {
  const params = new URLSearchParams({ month });
  if (employeeId) params.set("employeeId", employeeId);
  const response = await fetchWithAuth(apiUrl(`/api/v1/sales-control/admin/corrections?${params}`));
  return parseJson<{ corrections: SalesCorrectionHistoryItem[] }>(response);
}

export async function listEntryCorrections(entryId: string) {
  const response = await fetchWithAuth(
    apiUrl(`/api/v1/sales-control/admin/entries/${encodeURIComponent(entryId)}/corrections`)
  );
  return parseJson<{ corrections: SalesCorrection[] }>(response);
}

export async function createEntryCorrection(
  entryId: string,
  input: { clientName: string; boxes: number; paymentMinor: number; totalMarginMinor: number | null; reason: string },
  idempotencyKey: string
) {
  const response = await fetchWithAuth(
    apiUrl(`/api/v1/sales-control/admin/entries/${encodeURIComponent(entryId)}/corrections`),
    jsonInit("POST", input, idempotencyKey)
  );
  return parseJson<{ correction: SalesCorrection; message?: string }>(response);
}

function istParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(now);
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return { year: value("year"), month: value("month"), day: value("day") };
}

export function currentIstMonth(now = new Date()) {
  const { year, month } = istParts(now);
  return `${year}-${month}`;
}

export function currentIstDate(now = new Date()) {
  const { year, month, day } = istParts(now);
  return `${year}-${month}-${day}`;
}

export function shiftSalesMonth(month: string, offset: number) {
  const [year, value] = month.split("-").map(Number);
  const date = new Date(Date.UTC(year!, value! - 1 + offset, 1));
  return date.toISOString().slice(0, 7);
}

export function previousMonth(month: string) {
  return shiftSalesMonth(month, -1);
}

export function formatSalesDateTime(value?: string | null) {
  if (!value) return "Not available";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Not available";
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true
  }).format(date);
}

export function formatSalesDate(value?: string | null) {
  if (!value) return "Not available";
  const date = new Date(`${value}T12:00:00+05:30`);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric"
  }).format(date);
}

export function formatSalesMonth(value: string) {
  const date = new Date(`${value}-01T12:00:00+05:30`);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    month: "long",
    year: "numeric"
  }).format(date);
}

export function formatMinorMoney(minor: number | null | undefined) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format((minor ?? 0) / 100);
}

export function formatSignedMinorMoney(minor: number | null | undefined) {
  if (minor == null) return "—";
  const formatted = formatMinorMoney(Math.abs(minor));
  return minor > 0 ? `+${formatted}` : minor < 0 ? `-${formatted}` : formatted;
}

export function formatAchievement(value: number | null | undefined) {
  return value == null ? "Not assigned" : `${value.toFixed(2)}%`;
}

export function progressWidth(value: number | null | undefined) {
  return `${Math.min(100, Math.max(0, value ?? 0))}%`;
}

export function rupeesToMinor(value: string) {
  const normalized = value.replace(/,/g, "").trim();
  if (!/^\d+(\.\d{0,2})?$/.test(normalized)) return null;
  const [rupees, paise = ""] = normalized.split(".");
  return Number(rupees) * 100 + Number(paise.padEnd(2, "0"));
}

export function minorToRupeesInput(minor: number | null | undefined) {
  return ((minor ?? 0) / 100).toFixed(2);
}

export function newSalesIdempotencyKey() {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}
