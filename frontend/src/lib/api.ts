import { supabase } from "@/lib/supabase";

/**
 * Single place that knows where the API lives.
 *
 * There were eight hard-coded `http://localhost:8000` strings across the app,
 * which meant a deploy silently pointed the browser at the user's own machine.
 */

export const API_BASE = (
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000"
).replace(/\/+$/, "");

export function apiUrl(path: string): string {
  return `${API_BASE}${path.startsWith("/") ? path : `/${path}`}`;
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

/** Pull a useful message out of a FastAPI error body. */
async function errorMessage(response: Response): Promise<string> {
  try {
    const data = await response.json();
    const detail = data?.detail;
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail)) {
      const first = detail[0];
      if (first?.msg) {
        const field = Array.isArray(first.loc) ? first.loc.slice(1).join(".") : "";
        return field ? `${field}: ${first.msg}` : first.msg;
      }
    }
    if (typeof data?.message === "string") return data.message;
  } catch {
    /* not JSON */
  }
  return `Request failed (${response.status})`;
}

export interface RequestOptions extends Omit<RequestInit, "body"> {
  token?: string | null;
  body?: unknown;
}

export async function apiFetch(path: string, options: RequestOptions = {}): Promise<Response> {
  const { token, body, headers, ...rest } = options;
  let activeToken = token;

  if (!activeToken) {
    try {
      const { data } = await supabase.auth.getSession();
      activeToken = data.session?.access_token ?? null;
    } catch {
      /* ignore */
    }
  }

  const finalHeaders = new Headers(headers);
  if (activeToken) finalHeaders.set("Authorization", `Bearer ${activeToken}`);
  if (body !== undefined && !(body instanceof FormData)) {
    finalHeaders.set("Content-Type", "application/json");
  }

  let response = await fetch(apiUrl(path), {
    ...rest,
    headers: finalHeaders,
    body:
      body === undefined
        ? undefined
        : body instanceof FormData
          ? body
          : JSON.stringify(body),
  });

  // If unauthorized, attempt to refresh session in case access_token has expired
  if (response.status === 401) {
    try {
      const { data } = await supabase.auth.refreshSession();
      const refreshedToken = data.session?.access_token;
      if (refreshedToken && refreshedToken !== activeToken) {
        finalHeaders.set("Authorization", `Bearer ${refreshedToken}`);
        response = await fetch(apiUrl(path), {
          ...rest,
          headers: finalHeaders,
          body:
            body === undefined
              ? undefined
              : body instanceof FormData
                ? body
                : JSON.stringify(body),
        });
      }
    } catch {
      /* refresh failed */
    }
  }

  if (!response.ok) {
    throw new ApiError(await errorMessage(response), response.status);
  }
  return response;
}

export async function apiJson<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const response = await apiFetch(path, options);
  return (await response.json()) as T;
}

export interface HealthReport {
  status: string;
  generation: boolean;
  embeddings: boolean;
  export_pdf: boolean;
  export_docx: boolean;
}

export async function fetchHealth(): Promise<HealthReport | null> {
  try {
    return await apiJson<HealthReport>("/health");
  } catch {
    return null;
  }
}
