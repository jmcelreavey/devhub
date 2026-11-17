import type { HttpActionRoute } from "../../../packages/shared/actions/define.ts";

/**
 * Thin HTTP client for the local DevHub dashboard (Next.js, default
 * http://localhost:1337). Filesystem-backed tools (notes/docs/tasks/diagrams/
 * appraisal) do NOT use this — they talk to disk directly and work headless.
 *
 * Everything stateful or action-oriented (scripts, status, calendar,
 * work, repos, and all plugin ops) proxies through here so the dashboard process
 * stays the single source of truth: it owns the run registry, the loaded
 * secrets, and (for plugin) the active AWS profile.
 *
 * The client now sends an `Origin` header and, when `DEVHUB_API_SECRET` is
 * set, an `X-DevHub-Secret` header so sensitive dashboard routes can enforce
 * authentication instead of relying on a loose same-origin check.
 */

import { readRuntimeAccessToken, RUNTIME_ACCESS_HEADER } from "../../shared/runtime-access.ts";

export interface DashboardRequestOptions {
  method?: "GET" | "POST" | "PUT" | "DELETE" | "PATCH";
  /** JSON body (object) — serialized and sent with application/json. */
  body?: unknown;
  /** Query string params (string values only). */
  query?: Record<string, string | number | boolean | undefined>;
  /** Per-request timeout in ms (default 30s; raise for slow ops). */
  timeoutMs?: number;
  signal?: AbortSignal;
  headers?: Record<string, string>;
}

/** Raised when the dashboard returns a non-2xx response; carries the status + parsed payload. */
export class DashboardHttpError extends Error {
  constructor(
    readonly status: number,
    readonly payload: unknown,
    message: string,
  ) {
    super(message);
    this.name = "DashboardHttpError";
  }
}

/** Raised when the dashboard cannot be reached at all (not running / wrong port). */
export class DashboardUnreachableError extends Error {
  constructor(readonly baseUrl: string, readonly cause: unknown) {
    super(
      `Could not reach the DevHub dashboard at ${baseUrl}. Start it with \`npm run dev\` ` +
        `(or set DEVHUB_BASE_URL if it runs on another port).`,
    );
    this.name = "DashboardUnreachableError";
  }
}

/**
 * Raised when the dashboard accepted the connection but did not answer in time.
 * Kept distinct from unreachable: the server instructions tell agents that
 * "unreachable" means start the dashboard, which is wrong advice for a slow one.
 */
export class DashboardTimeoutError extends Error {
  constructor(readonly baseUrl: string, readonly path: string, readonly timeoutMs: number) {
    super(
      `The DevHub dashboard at ${baseUrl} is running but ${path} did not answer within ${Math.round(timeoutMs / 1000)}s. ` +
        "Retry once; if it keeps timing out, call status_exec to see which subprocess is blocking.",
    );
    this.name = "DashboardTimeoutError";
  }
}

export class DashboardClient {
  private readonly resolveBaseUrl: () => string;

  /**
   * A fixed URL, or a resolver called once per request. Resolving per request
   * is what lets a long-lived session follow the dashboard: one resolved at
   * startup kept calling whatever it found then, even after that server quit.
   */
  constructor(baseUrl: string | (() => string)) {
    this.resolveBaseUrl = typeof baseUrl === "string" ? () => baseUrl : baseUrl;
  }

  get baseUrl(): string {
    return this.resolveBaseUrl();
  }

  private buildUrl(baseUrl: string, path: string, query?: DashboardRequestOptions["query"]): string {
    const url = new URL(path.replace(/^\//, ""), baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined) url.searchParams.set(k, String(v));
      }
    }
    return url.toString();
  }

  private authHeaders(baseUrl: string): Record<string, string> {
    const headers: Record<string, string> = { Origin: baseUrl, "X-DevHub-Client": "mcp" };
    const secret = process.env.DEVHUB_API_SECRET?.trim();
    if (secret) headers["X-DevHub-Secret"] = secret;
    const runtimeToken = readRuntimeAccessToken(baseUrl);
    if (runtimeToken) headers[RUNTIME_ACCESS_HEADER] = runtimeToken;
    return headers;
  }

  /** Perform a request and return the parsed JSON (or text) body. Throws on non-2xx / unreachable. */
  async request<T = unknown>(path: string, opts: DashboardRequestOptions = {}): Promise<T> {
    const { method = "GET", body, query, timeoutMs = 30_000, signal, headers } = opts;
    // One resolution per request, so the URL, Origin and error all agree.
    const baseUrl = this.baseUrl;
    const url = this.buildUrl(baseUrl, path, query);
    if (new URL(url).origin !== new URL(baseUrl).origin) throw new Error("Dashboard requests must stay on the configured origin.");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res: Response;
    let text: string;
    try {
      res = await fetch(url, {
        method,
        redirect: "error",
        signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal,
        headers: {
          ...headers,
          ...this.authHeaders(baseUrl),
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      text = await res.text();
    } catch (err) {
      if (signal?.aborted) throw err;
      if (controller.signal.aborted) throw new DashboardTimeoutError(baseUrl, path, timeoutMs);
      throw new DashboardUnreachableError(baseUrl, err);
    } finally {
      clearTimeout(timer);
    }

    let payload: unknown = text;
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        /* leave as text */
      }
    }

    if (!res.ok) {
      const detail =
        payload && typeof payload === "object" && "error" in payload
          ? String((payload as { error: unknown }).error)
          : res.statusText || `HTTP ${res.status}`;
      throw new DashboardHttpError(res.status, payload, `Dashboard ${method} ${path} failed (${res.status}): ${detail}`);
    }
    return payload as T;
  }

  get<T = unknown>(path: string, query?: DashboardRequestOptions["query"], timeoutMs?: number): Promise<T> {
    return this.request<T>(path, { method: "GET", query, timeoutMs });
  }

  post<T = unknown>(path: string, body?: unknown, timeoutMs?: number): Promise<T> {
    return this.request<T>(path, { method: "POST", body, timeoutMs });
  }

  put<T = unknown>(path: string, body?: unknown, timeoutMs?: number): Promise<T> {
    return this.request<T>(path, { method: "PUT", body, timeoutMs });
  }

  patch<T = unknown>(path: string, body?: unknown, timeoutMs?: number): Promise<T> {
    return this.request<T>(path, { method: "PATCH", body, timeoutMs });
  }

  delete<T = unknown>(path: string, body?: unknown, timeoutMs?: number): Promise<T> {
    return this.request<T>(path, { method: "DELETE", body, timeoutMs });
  }
}

/** Send an action over the same HTTP route used by the dashboard. */
export function requestAction<T>(
  client: DashboardClient,
  route: HttpActionRoute | { reason: string },
  options: Omit<DashboardRequestOptions, "method"> & { pathParams?: Record<string, string> } = {},
): Promise<T> {
  if (!("path" in route)) throw new Error(`Action has no HTTP route: ${route.reason}`);
  const { pathParams, ...request } = options;
  const path = route.path.replace(/\[([^\]]+)\]/g, (_match, name: string) => {
    const value = pathParams && Object.hasOwn(pathParams, name) ? pathParams[name] : undefined;
    if (!value || value === "." || value === "..") throw new Error(`Invalid action path parameter: ${name}`);
    return encodeURIComponent(value);
  });
  if (route.method === "GET" && request.body === undefined) {
    if (request.timeoutMs !== undefined) return client.get<T>(path, request.query, request.timeoutMs);
    if (request.query !== undefined) return client.get<T>(path, request.query);
    return client.get<T>(path);
  }
  if (route.method === "POST" && request.query === undefined) {
    if (request.timeoutMs !== undefined) return client.post<T>(path, request.body, request.timeoutMs);
    return client.post<T>(path, request.body);
  }
  if (route.method === "DELETE" && request.query === undefined && request.body === undefined && request.timeoutMs === undefined) {
    return client.delete<T>(path);
  }
  return client.request<T>(path, { ...request, method: route.method });
}

/**
 * A tool result's content: plain text plus optional rendered blocks. Text-only
 * tools never see the distinction; tools using the ui.ts seam return
 * `ToolResult`, whose `UiResource` entries the SDK's plain-content type
 * rejects — so the wrapper must type `fn` (and itself) as `ToolResult`-shaped.
 * Narrowing `content` to text-only here is what made four UI-seam tools fail
 * typecheck while the identical pattern in tasks.ts (no wrapper) passed.
 */
export type DashboardToolResult = {
  content: Array<
    | { type: "text"; text: string }
    | { type: "resource"; resource: { uri: string; mimeType: string; text: string } }
  >;
  isError?: boolean;
};

/**
 * Wrap a dashboard-backed tool handler so any client error becomes a clean MCP
 * error result instead of an exception. Keeps every proxy tool's catch block
 * identical.
 */
export async function withDashboardErrors(
  fn: () => Promise<DashboardToolResult>,
): Promise<DashboardToolResult> {
  try {
    return await fn();
  } catch (err) {
    if (
      err instanceof DashboardUnreachableError ||
      err instanceof DashboardTimeoutError ||
      err instanceof DashboardHttpError
    ) {
      return { content: [{ type: "text", text: err.message }], isError: true };
    }
    const message = err instanceof Error ? err.message : String(err);
    return { content: [{ type: "text", text: `Unexpected error: ${message}` }], isError: true };
  }
}
