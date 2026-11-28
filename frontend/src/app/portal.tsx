/**
 * Shared helpers for the teacher (/:slug/admin) and student (/:slug/app) portals:
 * data loading from /api/v1/t/<slug>/…, formatting, and a side drawer for forms.
 */
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react"
import { api, errorMessage } from "./api"
import { useTenantSlug } from "./tenant-router"
import { Button, EmptyState, Icon } from "./ui"

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE"

/** Calls a teacher-site endpoint for the current /:slug. */
export function useTenantCall() {
  const slug = useTenantSlug()!
  return useCallback(
    <T,>(method: Method, path: string, body?: unknown, idempotencyKey?: string) =>
      api<T>(method, `/t/${slug}${path}`, body, { idempotencyKey }),
    [slug],
  )
}

/** GET + state. Pass null to skip. `reload()` re-fetches. */
export function useTenantData<T>(path: string | null) {
  const call = useTenantCall()
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(Boolean(path))

  const reload = useCallback(async () => {
    if (!path) return
    setLoading(true)
    try {
      setData(await call<T>("GET", path))
      setError(null)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setLoading(false)
    }
  }, [call, path])

  useEffect(() => {
    void reload()
  }, [reload])

  return { data, error, loading, reload, setData }
}

export interface Paged<T> {
  items: T[]
  page: number
  limit: number
  total: number
  totalPages: number
}

// ── Parents: which child is being viewed (?studentId=<user id>) ──
const childKey = (slug: string) => `classora-child-${slug}`
export function useSelectedChild(): [string | null, (id: string) => void] {
  const slug = useTenantSlug()!
  const [id, setId] = useState<string | null>(() => {
    try {
      return localStorage.getItem(childKey(slug))
    } catch {
      return null
    }
  })
  const select = (next: string) => {
    setId(next)
    try {
      localStorage.setItem(childKey(slug), next)
    } catch {
      /* ignore */
    }
  }
  return [id, select]
}
export const withChild = (path: string, childId: string | null) =>
  childId ? `${path}${path.includes("?") ? "&" : "?"}studentId=${childId}` : path

// ── Formatting (IST) ──
const TZ = "Asia/Kolkata"
export const inr = (paise: number | null | undefined) =>
  `₹${Math.round((paise ?? 0) / 100).toLocaleString("en-IN")}`
export const toPaise = (rupees: string | number) => Math.round(Number(rupees) * 100)
export const fmtDate = (d: string | Date, opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" }) =>
  new Date(d).toLocaleDateString("en-IN", { timeZone: TZ, ...opts })
export const fmtDay = (d: string | Date) => fmtDate(d, { day: "2-digit" })
export const fmtMon = (d: string | Date) => fmtDate(d, { month: "short" }).toUpperCase()
export const monthLabel = (ym: string) =>
  new Date(`${ym}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" })
export const todayIST = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date())
export const thisMonth = () => todayIST().slice(0, 7)
export const shiftMonth = (ym: string, by: number) => {
  const [y, m] = ym.split("-").map(Number)
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7)
}
export const longToday = () =>
  new Date().toLocaleDateString("en-IN", { timeZone: TZ, weekday: "long", day: "numeric", month: "long" })
export function greeting() {
  const h = Number(new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "numeric", hourCycle: "h23" }).format(new Date()))
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening"
}
export function timeAgo(d: string) {
  const mins = (Date.now() - new Date(d).getTime()) / 60000
  if (mins < 60) return `${Math.max(1, Math.floor(mins))} min ago`
  if (mins < 1440) return `${Math.floor(mins / 60)}h ago`
  return `${Math.floor(mins / 1440)}d ago`
}
export const initialsOf = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase() || "?"
const palette = ["#e7e4ff", "#ffe8d9", "#d8f2eb", "#f8e0ee", "#e1edfa"]
export const colorOf = (id: string) => palette[(id.charCodeAt(0) + id.charCodeAt(id.length - 1)) % palette.length]
export const newIdempotencyKey = () => `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`

// ── Batch schedule ──
export type Slot = { day: "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun"; start: string; end: string }
export const DAYS: Slot["day"][] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
export const DAY_LABEL: Record<Slot["day"], string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" }
export const to12h = (t: string) => {
  const [h, m] = t.split(":").map(Number)
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`
}
export const scheduleText = (slots: Slot[] | null | undefined) =>
  slots && slots.length
    ? `${slots.map((s) => DAY_LABEL[s.day]).join(", ")} · ${to12h(slots[0].start)}–${to12h(slots[0].end)}`
    : "No schedule set"
/** Today's weekday key in IST. */
export const todayKey = (): Slot["day"] =>
  new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short" }).format(new Date()).toLowerCase().slice(0, 3) as Slot["day"]
export const nowHHMM = () => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date())

// ── UI pieces ──
export function Drawer({
  title,
  subtitle,
  onClose,
  onSubmit,
  submitLabel,
  busy,
  error,
  children,
}: {
  title: string
  subtitle?: string
  onClose: () => void
  onSubmit?: () => unknown
  submitLabel?: string
  busy?: boolean
  error?: string | null
  children: ReactNode
}) {
  const submit = (e: FormEvent) => {
    e.preventDefault()
    void onSubmit?.()
  }
  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <form className="drawer" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <div className="drawer-head">
          <div>
            <h2>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <button type="button" className="icon-button" aria-label="Close" onClick={onClose}>
            <Icon name="X" />
          </button>
        </div>
        <div className="drawer-body form-stack">
          {children}
          {error && <small className="field-error">{error}</small>}
          {onSubmit && (
            <div className="drawer-actions">
              <Button type="submit" disabled={busy} icon="Check">
                {busy ? "Saving…" : (submitLabel ?? "Save")}
              </Button>
              <Button variant="secondary" onClick={onClose}>
                Cancel
              </Button>
            </div>
          )}
        </div>
      </form>
    </div>
  )
}

/** Loading / error / empty wrapper. */
export function Loadable({
  loading,
  error,
  empty,
  emptyIcon = "Inbox",
  emptyTitle,
  emptyText,
  children,
}: {
  loading: boolean
  error: string | null
  empty?: boolean
  emptyIcon?: string
  emptyTitle?: string
  emptyText?: string
  children: ReactNode
}) {
  if (error) return <EmptyState icon="TriangleAlert" title="Couldn’t load this" text={error} />
  if (loading && empty !== false) return <p className="loading-line">Loading…</p>
  if (empty) return <EmptyState icon={emptyIcon} title={emptyTitle ?? "Nothing here yet"} text={emptyText ?? ""} />
  return <>{children}</>
}

/** Run an async action with busy/error state. */
export function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
      return true
    } catch (e) {
      setError(errorMessage(e))
      return false
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, setError, run }
}
