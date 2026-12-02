/**
 * Platform console store, backed by the Classora API (/api/v1/platform/*).
 *
 * Keeps the same exports the platform pages already use (usePlatform, approveTeacher, …)
 * so the UI didn't need a rewrite. Server data: teachers (tenants), activity, plans, owner.
 *
 * NOT on the server yet (kept in this browser only, clearly a placeholder):
 *  - subscription renewal date / "paid" flag (no platform billing backend yet)
 *  - console settings (trial days, auto-suspend, 2FA toggle)
 */
import { useEffect, useSyncExternalStore } from "react"
import { APP_HOST, api, auth, errorMessage, hasSession } from "./api"

export type TeacherStatus = "pending" | "trial" | "active" | "suspended" | "rejected"
export type PlanName = "Trial" | "Starter" | "Pro" | "Institute"
type ApiPlan = "free" | "pro" | "premium"
type ApiStatus = "pending" | "active" | "rejected" | "suspended" | "archived"

/** UI plan ⇄ backend plan. "Starter" has no backend plan and is treated as Pro. */
const toApiPlan: Record<PlanName, ApiPlan> = { Trial: "free", Starter: "pro", Pro: "pro", Institute: "premium" }
const fromApiPlan: Record<ApiPlan, PlanName> = { free: "Trial", pro: "Pro", premium: "Institute" }

/** Monthly price in rupees, refreshed from GET /platform/plans. */
export const planPrices: Record<PlanName, number> = { Trial: 0, Starter: 399, Pro: 999, Institute: 2499 }
/** Plan names as the super admin set them (Plans & pricing). */
export const planLabels: Record<PlanName, string> = { Trial: "Trial", Starter: "Pro", Pro: "Pro", Institute: "Institute" }

export interface TeacherAccount {
  id: string
  name: string
  brand: string
  subject: string
  email: string
  phone: string
  /** individual teacher or coaching centre (centres can add more teachers) */
  kind: "individual" | "coaching_center"
  /** URL slug: classora.cygnatrix.com/<subdomain> (name kept for the existing UI). */
  subdomain: string
  customDomain: string
  customDomainStatus: string
  domains: { id: string; domain: string; status: string; isPrimary: boolean }[]
  url: string
  plan: PlanName
  status: TeacherStatus
  students: number
  renewsOn: string
  paid: boolean
  joinedOn: string
  note: string
  rejectionReason: string | null
}

export interface LogEntry {
  id: string
  at: string
  icon: string
  text: string
  kind: "approval" | "subscription" | "account" | "security"
}

interface OwnerInfo {
  name: string
  email: string
}

interface PlatformSettings {
  trialDays: number
  autoSuspend: boolean
  twoFactor: boolean
}

interface PlatformState {
  teachers: TeacherAccount[]
  log: LogEntry[]
  owner: OwnerInfo
  settings: PlatformSettings
  loading: boolean
  loaded: boolean
  error: string | null
}

const DAY = 86400000
const iso = (ms: number) => new Date(ms).toISOString()

// ── Local-only placeholders ──────────────────────────────────────────────
const BILLING_KEY = "classora-billing-v1"
const SETTINGS_KEY = "classora-console-settings-v1"
type Billing = Record<string, { renewsOn?: string; paid?: boolean }>

function readJson<T>(key: string, fallback: T): T {
  try {
    return { ...fallback, ...(JSON.parse(localStorage.getItem(key) || "null") ?? {}) }
  } catch {
    return fallback
  }
}
function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* storage unavailable */
  }
}
let billing: Billing = readJson<Billing>(BILLING_KEY, {})

// ── Store plumbing ───────────────────────────────────────────────────────
let state: PlatformState = {
  teachers: [],
  log: [],
  owner: { name: "", email: "" },
  settings: readJson<PlatformSettings>(SETTINGS_KEY, { trialDays: 14, autoSuspend: true, twoFactor: false }),
  loading: false,
  loaded: false,
  error: null,
}
const listeners = new Set<() => void>()
function commit(change: Partial<PlatformState>) {
  state = { ...state, ...change }
  listeners.forEach((l) => l())
}

let reportError: (message: string) => void = (m) => console.error(m)
/** AppProvider wires this to its toast. */
export function setPlatformErrorReporter(fn: (message: string) => void) {
  reportError = fn
}

// ── API → UI mapping ─────────────────────────────────────────────────────
interface ApiTenant {
  id: string
  name: string
  slug: string
  plan: ApiPlan
  status: ApiStatus
  kind?: "individual" | "coaching_center"
  createdAt: string
  approvedAt: string | null
  rejectionReason: string | null
  applicationJson: { subject?: string; about?: string; city?: string } | null
  subject: string | null
  contactEmail: string | null
  contactPhone: string | null
  owner: { id: string; name: string; phone: string | null; email: string | null }
  domains: { id: string; domain: string; status: string; isPrimary: boolean }[]
  url: string
  activeStudents: number
}

function toAccount(t: ApiTenant, trialDays: number): TeacherAccount {
  const status: TeacherStatus =
    t.status === "active" ? (t.plan === "free" ? "trial" : "active") : t.status === "archived" ? "suspended" : t.status
  const start = new Date(t.approvedAt ?? t.createdAt).getTime()
  const local = billing[t.id] ?? {}
  const custom = t.domains.find((d) => d.isPrimary) ?? t.domains[0]
  return {
    id: t.id,
    name: t.owner.name || t.name,
    brand: t.name,
    kind: t.kind ?? "individual",
    subject: t.subject ?? t.applicationJson?.subject ?? "",
    email: t.contactEmail ?? t.owner.email ?? "",
    phone: t.owner.phone ?? t.contactPhone ?? "",
    subdomain: t.slug,
    customDomain: custom?.domain ?? "",
    customDomainStatus: custom?.status ?? "",
    domains: t.domains,
    url: t.url,
    plan: fromApiPlan[t.plan],
    status,
    students: t.activeStudents,
    renewsOn: local.renewsOn ?? iso(start + (t.plan === "free" ? trialDays : 30) * DAY),
    paid: local.paid ?? t.plan !== "free",
    joinedOn: t.createdAt,
    note: t.applicationJson?.about ?? "",
    rejectionReason: t.rejectionReason,
  }
}

interface ApiActivity {
  id: string
  at: string
  action: string
  tenant: { name: string; slug: string; owner: { name: string } } | null
  actor: string | null
  after: Record<string, unknown> | null
  /** Only on tenant.delete: what was deleted (the tenant row no longer exists). */
  before?: { name?: string; slug?: string } | null
}

function toLog(a: ApiActivity): LogEntry {
  const who = a.tenant?.owner.name || a.tenant?.name || "A teacher"
  const after = a.after ?? {}
  const base = { id: a.id, at: a.at }
  switch (a.action) {
    case "tenant.delete":
      return {
        ...base,
        kind: "account",
        icon: "Trash2",
        text: `${a.before?.name ?? "An institute"} (${APP_HOST}/${a.before?.slug ?? "?"}) was permanently deleted${a.actor ? ` by ${a.actor}` : ""}`,
      }
    case "tenant.apply":
      return { ...base, kind: "approval", icon: "UserPlus", text: `${who} requested a new workspace` }
    case "tenant.resubmit":
      return { ...base, kind: "approval", icon: "RotateCcw", text: `${who} resubmitted their application` }
    case "tenant.approve":
      return { ...base, kind: "approval", icon: "BadgeCheck", text: `${who} was approved · ${APP_HOST}/${a.tenant?.slug}` }
    case "tenant.reject":
      return { ...base, kind: "approval", icon: "CircleX", text: `${who}’s request was declined` }
    case "tenant.update": {
      if (after.status === "suspended") return { ...base, kind: "account", icon: "PauseCircle", text: `${who}’s workspace was suspended` }
      if (after.status === "active") return { ...base, kind: "account", icon: "PlayCircle", text: `${who}’s workspace was reactivated` }
      if (after.plan) return { ...base, kind: "subscription", icon: "Repeat", text: `${who} moved to the ${fromApiPlan[after.plan as ApiPlan]} plan` }
      if (after.slug) return { ...base, kind: "account", icon: "Globe2", text: `${who}’s address changed · ${APP_HOST}/${String(after.slug)}` }
      return { ...base, kind: "account", icon: "Pencil", text: `${who}’s workspace was updated` }
    }
    case "plans.update":
      return { ...base, kind: "subscription", icon: "Settings2", text: "Plans and prices were updated" }
    default:
      if (a.action.startsWith("domain.")) {
        return { ...base, kind: "account", icon: "Globe2", text: `${who} · custom domain ${a.action.split(".")[1]}` }
      }
      return { ...base, kind: "account", icon: "Activity", text: `${who} · ${a.action}` }
  }
}

// ── Loading ──────────────────────────────────────────────────────────────
async function fetchAllTenants(): Promise<ApiTenant[]> {
  const all: ApiTenant[] = []
  for (let page = 1; page < 50; page++) {
    const r = await api<{ items: ApiTenant[]; totalPages: number }>("GET", `/platform/tenants?page=${page}&limit=100`)
    all.push(...r.items)
    if (page >= r.totalPages) break
  }
  return all
}

let inflight: Promise<void> | null = null

/** Reload everything from the server. Safe to call often (deduplicated). */
export function refreshPlatform(): Promise<void> {
  if (!hasSession()) return Promise.resolve()
  inflight ??= (async () => {
    commit({ loading: true })
    try {
      const [tenants, activity, plans, me] = await Promise.all([
        fetchAllTenants(),
        api<{ items: ApiActivity[] }>("GET", "/platform/activity?limit=60"),
        api<{ items: { code: ApiPlan; pricePaise: number }[] }>("GET", "/platform/plans"),
        auth.me(),
      ])
      for (const p of plans.items as { code: ApiPlan; pricePaise: number; name?: string }[]) {
        const label = p.name || fromApiPlan[p.code]
        if (p.code === "free") planLabels.Trial = label
        if (p.code === "pro") planLabels.Pro = planLabels.Starter = label
        if (p.code === "premium") planLabels.Institute = label
        const rupees = Math.round(p.pricePaise / 100)
        if (p.code === "free") planPrices.Trial = rupees
        if (p.code === "pro") planPrices.Pro = planPrices.Starter = rupees
        if (p.code === "premium") planPrices.Institute = rupees
      }
      commit({
        teachers: tenants.map((t) => toAccount(t, state.settings.trialDays)),
        log: activity.items.map(toLog),
        owner: { name: me.user.name, email: me.user.email ?? "" },
        loading: false,
        loaded: true,
        error: null,
      })
    } catch (e) {
      commit({ loading: false, error: errorMessage(e) })
    } finally {
      inflight = null
    }
  })()
  return inflight
}

let mounted = 0
let timer: number | undefined

/** Subscribes to the store; while any console page is open, refreshes every 30s. */
export function usePlatform() {
  useEffect(() => {
    if (mounted++ === 0) {
      void refreshPlatform()
      timer = window.setInterval(() => {
        if (document.visibilityState === "visible") void refreshPlatform()
      }, 30_000)
    }
    return () => {
      if (--mounted === 0) window.clearInterval(timer)
    }
  }, [])
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => state,
    () => state,
  )
}

/** Run a server action, refresh, and surface failures. Resolves true on success. */
async function action(run: () => Promise<unknown>): Promise<boolean> {
  try {
    await run()
    await refreshPlatform()
    return true
  } catch (e) {
    reportError(errorMessage(e))
    await refreshPlatform()
    return false
  }
}

const find = (id: string) => state.teachers.find((t) => t.id === id)

// ── Slugs ────────────────────────────────────────────────────────────────
const reserved = new Set([
  "login", "signup", "join", "app", "admin", "platform", "teacher-signup", "courses", "teachers", "api",
  "internal", "static", "assets", "public", "classora", "cygnatrix", "support", "help", "about", "www", "t",
])

/** "Rahul Sir’s Studio" → "rahul-sirs-studio" (matches the backend's rules). */
export function slugify(value: string) {
  return value
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-")
    .slice(0, 40)
    .replace(/-+$/, "")
}

/** Instant client-side check; the server re-validates (and checks history/reserved words). */
export function validateSubdomain(value: string, ignoreId?: string) {
  if (!/^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){2,39}$/.test(value))
    return "Use 3–40 lowercase letters, numbers and single hyphens."
  if (reserved.has(value)) return "This name is reserved."
  const taken = state.teachers.some((t) => t.id !== ignoreId && t.status !== "rejected" && t.subdomain === value)
  return taken ? "This address is already taken." : null
}

// ── Actions (server) ─────────────────────────────────────────────────────
export function approveTeacher(id: string, slug: string, plan: PlanName) {
  return action(async () => {
    const t = find(id)
    const change: Record<string, string> = {}
    if (t && slug !== t.subdomain) change.slug = slug
    if (t && toApiPlan[plan] !== toApiPlan[t.plan]) change.plan = toApiPlan[plan]
    if (Object.keys(change).length) await api("PATCH", `/platform/tenants/${id}`, change)
    await api("POST", `/platform/tenants/${id}/approve`)
  })
}

export function rejectTeacher(id: string, reason = "Your application could not be approved at this time.") {
  return action(() => api("POST", `/platform/tenants/${id}/reject`, { reason }))
}

export function setTeacherStatus(id: string, status: TeacherStatus) {
  const apiStatus = status === "suspended" ? "suspended" : "active"
  return action(() => api("PATCH", `/platform/tenants/${id}`, { status: apiStatus }))
}

export interface DeletionResult {
  tenant: { name: string; slug: string }
  deleted: Record<string, number>
  usersDeleted: number
  usersKept: number
  filesDeleted: number | null
}

/**
 * PERMANENT: deletes the institute, all its data and files, and accounts that belonged
 * only to it. `confirmSlug` must equal the institute's link name. Throws on failure.
 */
export async function deleteInstitute(id: string, confirmSlug: string): Promise<DeletionResult> {
  const r = await api<DeletionResult>("POST", `/platform/tenants/${id}/delete`, { confirmSlug })
  await refreshPlatform()
  return r
}

/** Solo teacher ⇄ coaching centre (only centres can add more teachers). */
export function setInstituteKind(id: string, kind: "individual" | "coaching_center") {
  return action(() => api("PATCH", `/platform/tenants/${id}`, { kind }))
}

export function setTeacherPlan(id: string, plan: PlanName) {
  return action(() => api("PATCH", `/platform/tenants/${id}`, { plan: toApiPlan[plan] }))
}

/** Slug change (old link keeps redirecting) + custom domain add/replace/remove. */
export function setTeacherDomains(id: string, slug: string, customDomain: string) {
  return action(async () => {
    const t = find(id)
    if (!t) return
    if (slug !== t.subdomain) await api("PATCH", `/platform/tenants/${id}`, { slug })
    const next = customDomain.trim().toLowerCase()
    if (next === t.customDomain) return
    if (next) await api("POST", `/platform/tenants/${id}/domains`, { domain: next, includeWww: false })
    const old = t.domains.find((d) => d.domain === t.customDomain)
    if (old) await api("POST", `/platform/domains/${old.id}/disable`)
  })
}

// ── Actions (local placeholders until platform billing exists) ───────────
function saveBilling(id: string, change: { renewsOn?: string; paid?: boolean }) {
  billing = { ...billing, [id]: { ...billing[id], ...change } }
  writeJson(BILLING_KEY, billing)
  commit({ teachers: state.teachers.map((t) => (t.id === id ? { ...t, ...change } : t)) })
}

export function extendSubscription(id: string, days: number) {
  const t = find(id)
  if (!t) return
  const base = Math.max(Date.now(), new Date(t.renewsOn).getTime())
  saveBilling(id, { renewsOn: iso(base + days * DAY) })
}

export function markPaid(id: string) {
  const t = find(id)
  if (!t) return
  const base = Math.max(Date.now(), new Date(t.renewsOn).getTime())
  saveBilling(id, { paid: true, renewsOn: iso(base + 30 * DAY) })
  if (t.status === "suspended") void setTeacherStatus(id, "active")
}

export function updateSettings(change: Partial<PlatformSettings>) {
  const settings = { ...state.settings, ...change }
  writeJson(SETTINGS_KEY, settings)
  commit({ settings })
}

// ── Owner account ────────────────────────────────────────────────────────
/** Platform sign-in. Returns an error message, or null on success. */
export async function loginOwner(email: string, password: string): Promise<string | null> {
  try {
    const { user } = await auth.passwordLogin(email.trim(), password)
    if (!user.isPlatformAdmin) {
      await auth.logout()
      return "This account doesn’t have platform access."
    }
    void refreshPlatform()
    return null
  } catch (e) {
    return errorMessage(e)
  }
}

export async function changeOwnerPassword(current: string, next: string): Promise<string | null> {
  if (next === current) return "Choose a password you haven’t used before."
  try {
    await auth.setPassword(next, current)
    return null
  } catch (e) {
    return errorMessage(e)
  }
}

export function updateOwner(name: string, email: string) {
  return action(() => api("PATCH", "/me/profile", { name: name.trim(), email: email.trim() || null }))
}

// ── Formatting helpers ───────────────────────────────────────────────────
export function daysLeft(isoDate: string) {
  return Math.ceil((new Date(isoDate).getTime() - Date.now()) / DAY)
}

export function formatDate(isoDate: string) {
  return new Date(isoDate).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })
}

export function timeAgo(isoDate: string) {
  const hours = (Date.now() - new Date(isoDate).getTime()) / 3600000
  if (hours < 1) return "Just now"
  if (hours < 24) return `${Math.floor(hours)}h ago`
  return `${Math.floor(hours / 24)}d ago`
}
