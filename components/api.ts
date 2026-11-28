"use client";

export const API_BASE = process.env.NEXT_PUBLIC_BASE_PATH || "";

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type RequestOptions = Omit<RequestInit, "body"> & {
  body?: unknown;
  timeout?: number;
};

export async function api<T>(
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeout ?? 45000);
  const onAbort = () => controller.abort();
  options.signal?.addEventListener("abort", onAbort, { once: true });
  const form =
    typeof FormData !== "undefined" && options.body instanceof FormData;
  const headers = new Headers(options.headers);
  if (options.body !== undefined && !form)
    headers.set("Content-Type", "application/json");
  try {
    const response = await fetch(`${API_BASE}${path}`, {
      ...options,
      body:
        options.body === undefined
          ? undefined
          : form
            ? (options.body as FormData)
            : JSON.stringify(options.body),
      headers,
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
    });
    const text = await response.text();
    let result: unknown;
    try {
      result = text ? JSON.parse(text) : null;
    } catch {
      throw new ApiError(
        response.ok
          ? "服务返回了无法识别的内容，请稍后重试。"
          : `服务暂时不可用（${response.status}），请稍后重试。`,
        response.status,
      );
    }
    if (!response.ok) {
      const error = result as {
        error?: string | { message?: string };
        message?: string;
      } | null;
      const message =
        typeof error?.error === "string"
          ? error.error
          : error?.error?.message ||
            error?.message ||
            `请求未完成（${response.status}）`;
      if (response.status === 401 && path !== "/api/auth")
        window.dispatchEvent(new Event("roost:unauthorized"));
      throw new ApiError(message, response.status);
    }
    return result as T;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error instanceof Error && error.name === "AbortError")
      throw new ApiError(
        "连接超时。请求可能已收到，重试时会沿用原任务编号。",
        0,
      );
    throw new ApiError("暂时无法连接服务，请检查网络后重试。", 0);
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "操作未完成，请重试。";
}
export function uid() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  // Older mobile browsers and HTTP LAN previews still expose getRandomValues.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
export function formatTime(value?: string) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : new Intl.DateTimeFormat("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      }).format(date);
}
export function rate(value: number | null | undefined) {
  return typeof value === "number" && Number.isFinite(value)
    ? `${(value * 100).toFixed(1)}%`
    : "尚无数据";
}
export function bytes(value: number) {
  return value < 1024
    ? `${value} B`
    : value < 1024 * 1024
      ? `${(value / 1024).toFixed(1)} KB`
      : `${(value / 1024 / 1024).toFixed(1)} MB`;
}

export type PendingMessage = { requestId: string; content: string };
const pendingKey = (roomId: string) => `roost.pending.${roomId}`;
export function readPending(roomId: string): PendingMessage | null {
  try {
    const data = JSON.parse(localStorage.getItem(pendingKey(roomId)) || "null");
    return data?.requestId && typeof data.content === "string" ? data : null;
  } catch {
    return null;
  }
}
export function savePending(roomId: string, data: PendingMessage | null) {
  if (data) localStorage.setItem(pendingKey(roomId), JSON.stringify(data));
  else localStorage.removeItem(pendingKey(roomId));
}
