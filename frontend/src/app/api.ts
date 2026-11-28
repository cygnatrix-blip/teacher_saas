/**
 * Classora API client.
 *
 * - Same-origin: every request goes to /api/v1 on the current host (Vite proxies it in dev,
 *   Caddy in production). No CORS.
 * - Access token (15 min) in memory + storage; refresh token rotated by the backend.
 *   A 401 TOKEN_EXPIRED triggers ONE refresh (shared by concurrent requests), then a retry.
 * - Errors are thrown as ApiError with the backend's { code, message, details }.
 */

export const APP_URL = (import.meta.env.VITE_APP_URL as string | undefined) || "https://classora.cygnatrix.com"
export const APP_HOST = APP_URL.replace(/^https?:\/\//, "").replace(/\/$/, "")
/** Public link to a teacher's site: this origin when running locally, APP_URL in production. */
export function siteUrl(slug: string) {
  const local = typeof window !== "undefined" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname)
  return `${local ? window.location.origin : APP_URL}/${slug}`
}
export const displayUrl = (url: string) => url.replace(/^https?:\/\//, "")

const BASE = "/api/v1"
const TOKENS_KEY = "classora-auth"

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message)
  }
}

export interface ApiUser {
  id: string
  phone: string
  email: string | null
  name: string
  avatarUrl: string | null
  isPlatformAdmin: boolean
}

interface Tokens {
  accessToken: string
  refreshToken: string
}

let tokens: Tokens | null = (() => {
  try {
    return JSON.parse(localStorage.getItem(TOKENS_KEY) || "null") as Tokens | null
  } catch {
    return null
  }
})()

const authListeners = new Set<(signedIn: boolean) => void>()

export function setTokens(next: Tokens | null) {
  tokens = next
  try {
    if (next) localStorage.setItem(TOKENS_KEY, JSON.stringify(next))
    else localStorage.removeItem(TOKENS_KEY)
  } catch {
    /* storage unavailable: keep in memory */
  }
  authListeners.forEach((l) => l(Boolean(next)))
}

export const hasSession = () => Boolean(tokens)
/** For requests made outside api() (file uploads with progress). */
export const getAccessToken = () => tokens?.accessToken ?? null
/** Refresh the access token now (shared with api()'s automatic refresh). */
export const refreshSession = () => refreshTokens()

/** Notified when tokens are cleared (e.g. refresh failed) so the UI can sign out. */
export function onAuthChange(listener: (signedIn: boolean) => void) {
  authListeners.add(listener)
  return () => {
    authListeners.delete(listener)
  }
}

let refreshing: Promise<boolean> | null = null

async function refreshTokens(): Promise<boolean> {
  if (!tokens) return false
  refreshing ??= (async () => {
    try {
      const res = await fetch(`${BASE}/auth/refresh`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ refreshToken: tokens!.refreshToken }),
      })
      if (!res.ok) {
        setTokens(null)
        return false
      }
      const body = (await res.json()) as { tokens: Tokens }
      setTokens(body.tokens)
      return true
    } catch {
      return false
    } finally {
      refreshing = null
    }
  })()
  return refreshing
}

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE"

export async function api<T = unknown>(
  method: Method,
  path: string,
  body?: unknown,
  opts: { idempotencyKey?: string; retried?: boolean; keepalive?: boolean } = {},
): Promise<T> {
  const headers: Record<string, string> = {}
  if (body !== undefined) headers["content-type"] = "application/json"
  if (tokens) headers.authorization = `Bearer ${tokens.accessToken}`
  if (opts.idempotencyKey) headers["idempotency-key"] = opts.idempotencyKey

  let res: Response
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      // keepalive: the request survives the page being hidden/closed (exam screen events).
      keepalive: opts.keepalive,
    })
  } catch {
    throw new ApiError(0, "NETWORK_ERROR", "Can’t reach the server. Is the backend running?")
  }

  if (res.status === 401 && tokens && !opts.retried && !path.startsWith("/auth/refresh")) {
    const data = (await res.clone().json().catch(() => ({}))) as { code?: string }
    if (data.code === "TOKEN_EXPIRED" && (await refreshTokens())) {
      return api<T>(method, path, body, { ...opts, retried: true })
    }
  }

  if (res.status === 204) return undefined as T
  const data = (await res.json().catch(() => null)) as
    | (T & { code?: string; message?: string; details?: unknown })
    | null
  if (!res.ok) {
    if (res.status === 401 && tokens) setTokens(null)
    throw new ApiError(
      res.status,
      data?.code ?? "HTTP_ERROR",
      data?.message ?? `Request failed (${res.status})`,
      data?.details,
    )
  }
  return data as T
}

/** Download a file from the API with the user's token (e.g. a CSV template). */
export async function downloadFile(path: string, filename: string, retried = false): Promise<void> {
  const res = await fetch(`${BASE}${path}`, { headers: tokens ? { authorization: `Bearer ${tokens.accessToken}` } : {} })
  if (res.status === 401 && !retried && (await refreshTokens())) return downloadFile(path, filename, true)
  if (!res.ok) throw new ApiError(res.status, "DOWNLOAD_FAILED", `Download failed (${res.status})`)
  const url = URL.createObjectURL(await res.blob())
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

/** First field error from a VALIDATION_ERROR, else the message. */
export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    const fields = (e.details as { fieldErrors?: Record<string, string[]> } | undefined)?.fieldErrors
    const first = fields && Object.values(fields).flat()[0]
    return first || e.message
  }
  return e instanceof Error ? e.message : "Something went wrong"
}

// ── Auth helpers ──────────────────────────────────────────────

export const auth = {
  requestOtp: (phone: string) =>
    api<{ sent: boolean; expiresInSeconds: number }>("POST", "/auth/otp/request", { phone }),

  async verifyOtp(phone: string, otp: string, name?: string) {
    const r = await api<{ user: ApiUser; isNewUser: boolean; tokens: Tokens }>(
      "POST",
      "/auth/otp/verify",
      { phone, otp, name },
    )
    setTokens(r.tokens)
    return r
  },

  /**
   * Email a 6-digit sign-in / sign-up code. Pass the institute slug on an institute's
   * page: the code then comes from the institute's own email when it is set up.
   */
  requestEmailOtp: (email: string, slug?: string) =>
    api<{ sent: boolean; expiresInSeconds: number }>("POST", `${slug ? `/t/${slug}` : ""}/auth/email-otp/request`, { email }),

  async verifyEmailOtp(email: string, otp: string, name?: string, slug?: string) {
    const r = await api<{ user: ApiUser; isNewUser: boolean; tokens: Tokens }>("POST", `${slug ? `/t/${slug}` : ""}/auth/email-otp/verify`, { email, otp, name })
    setTokens(r.tokens)
    return r
  },

  async passwordLogin(identifier: string, password: string) {
    const r = await api<{ user: ApiUser; tokens: Tokens }>("POST", "/auth/password/login", {
      identifier,
      password,
    })
    setTokens(r.tokens)
    return r
  },

  async setPassword(newPassword: string, currentPassword?: string) {
    const r = await api<{ ok: boolean; tokens: Tokens | null }>("POST", "/auth/password", {
      newPassword,
      currentPassword,
    })
    if (r.tokens) setTokens(r.tokens)
    return r
  },

  me: () => api<{ user: ApiUser }>("GET", "/auth/me"),

  async logout() {
    const t = tokens
    setTokens(null)
    if (t) await api("POST", "/auth/logout", { refreshToken: t.refreshToken }).catch(() => undefined)
  },
}
