/**
 * /:slug — a teacher's site (classora.cygnatrix.com/sayanclasses, localhost:8443/sayanclasses).
 * Loads the public site from the API and provides it as `tenant` to every page below,
 * so the existing landing/login/app/admin pages render that teacher's real data.
 */
import { useContext, useEffect, useState } from "react"
import { Outlet, useLocation, useNavigate } from "react-router"
import { ApiError, api, errorMessage } from "./api"
import type { Course, SiteContent, Tenant } from "./data"
import { AppContext, Logo } from "./ui"
import { DomainTenantContext, useTenantSlug } from "./tenant-router"
import { isSiteDoc, type SiteDoc } from "../site/types"
import { useAppManifest } from "./pwa"

/** Calls a tenant-scoped endpoint: /api/v1/t/<slug>/... */
export const tenantApi = <T,>(slug: string, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown) =>
  api<T>(method, `/t/${slug}${path}`, body)

interface PublicSite {
  tenant: { id: string; name: string; slug: string; canonicalUrl: string }
  branding: { logoUrl: string | null; brandColor: string }
  teacher: { name: string; avatarUrl: string | null }
  tagline: string | null
  bio: string | null
  subject: string | null
  contact: { phone: string | null; email: string | null; address: string | null }
  site: SiteContent
  doc: SiteDoc | null
  batches: {
    id: string
    name: string
    subject: string | null
    board: string | null
    description: string | null
    schedule: { day: string; start: string; end: string }[] | null
    feeAmountPaise: number
    feeCycle: string
    seatsLeft: number | null
    color: string | null
  }[]
}

// ── colour helpers: brand colour → dark/soft variants used by the theme ──
const hex = (c: string) => (/^#[0-9a-f]{6}$/i.test(c) ? c : "#533afd")
const mix = (c: string, target: number, amount: number) => {
  const n = parseInt(hex(c).slice(1), 16)
  const ch = [n >> 16, (n >> 8) & 255, n & 255].map((v) => Math.round(v + (target - v) * amount))
  return `#${ch.map((v) => v.toString(16).padStart(2, "0")).join("")}`
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase() || "CL"

const DAY: Record<string, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" }
const to12h = (t: string) => {
  const [h, m] = t.split(":").map(Number)
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`
}

function toCourse(b: PublicSite["batches"][number], fallbackColor: string): Course {
  const slots = b.schedule ?? []
  return {
    id: b.id,
    title: b.name,
    board: b.board ?? b.subject ?? "All boards",
    schedule: slots.length
      ? `${slots.map((s) => DAY[s.day] ?? s.day).join(", ")} · ${to12h(slots[0].start)}`
      : "Schedule on request",
    fee: `₹${Math.round(b.feeAmountPaise / 100).toLocaleString("en-IN")}`,
    seats: b.seatsLeft,
    color: b.color ?? fallbackColor,
    description: b.description,
  }
}

export function toTenant(s: PublicSite): Tenant {
  const color = hex(s.branding.brandColor)
  const teacherName = s.teacher.name || s.tenant.name
  return {
    slug: s.tenant.slug,
    domains: [],
    name: teacherName,
    shortName: initials(teacherName),
    logoUrl: s.branding.logoUrl,
    title: s.tenant.name,
    subject: s.subject ?? "",
    color,
    colorDark: mix(color, 0, 0.18),
    colorSoft: mix(color, 255, 0.9),
    phone: s.contact.phone ?? "",
    location: s.contact.address ?? "",
    experience: s.site.experience ?? "",
    students: s.site.studentsTaught ?? "",
    courses: s.batches.map((b) => toCourse(b, color)),
    bio: s.bio,
    tagline: s.tagline,
    email: s.contact.email ?? "",
    site: s.site ?? {},
    doc: isSiteDoc(s.doc) ? s.doc : null,
  }
}

type LoadState = { status: "loading" } | { status: "ready"; tenant: Tenant } | { status: "missing" } | { status: "error"; message: string }

export function TenantRoute() {
  const slug = useTenantSlug() ?? ""
  const onOwnDomain = useContext(DomainTenantContext) !== null
  const parent = useContext(AppContext)
  const navigate = useNavigate()
  const location = useLocation()
  const [state, setState] = useState<LoadState>({ status: "loading" })

  useEffect(() => {
    let cancelled = false
    setState({ status: "loading" })
    api<PublicSite>("GET", `/t/${encodeURIComponent(slug)}/public/site`)
      .then((site) => {
        if (cancelled) return
        // Old slug: the API followed the 308 to the new one → update the address bar.
        if (site.tenant.slug !== slug && !onOwnDomain) {
          navigate(location.pathname.replace(`/${slug}`, `/${site.tenant.slug}`) + location.hash, { replace: true })
          return
        }
        setState({ status: "ready", tenant: toTenant(site) })
      })
      .catch((e) => {
        if (cancelled) return
        if (e instanceof ApiError && (e.status === 404 || e.code === "TENANT_NOT_FOUND")) setState({ status: "missing" })
        else setState({ status: "error", message: errorMessage(e) })
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug])

  useAppManifest(
    state.status === "ready" ? (onOwnDomain ? "/api/v1/public/manifest.webmanifest" : `/api/v1/t/${encodeURIComponent(slug)}/public/manifest.webmanifest`) : null,
    state.status === "ready" ? (state.tenant.doc?.theme.primary ?? state.tenant.color) : undefined,
  )

  useEffect(() => {
    if (state.status !== "ready") return
    const root = document.documentElement
    root.style.setProperty("--brand", state.tenant.color)
    root.style.setProperty("--brand-dark", state.tenant.colorDark)
    root.style.setProperty("--brand-soft", state.tenant.colorSoft)
    document.title = `${state.tenant.title} · Classora`
  }, [state])

  if (!parent) return null
  if (state.status === "loading") {
    return (
      <div className="guard-screen">
        <div className="guard-card">
          <Logo dark />
          <p>Loading…</p>
        </div>
      </div>
    )
  }
  if (state.status === "missing" || state.status === "error") {
    return (
      <div className="not-found">
        <Logo dark />
        <strong>{state.status === "missing" ? "404" : "Oops"}</strong>
        <h1>{state.status === "missing" ? "This institute isn’t on Classora yet." : "We couldn’t load this page."}</h1>
        <p>
          {state.status === "missing"
            ? "Check the link, or the teacher’s website may still be waiting for approval."
            : state.message}
        </p>
        <a href="/" className="btn btn-primary">
          Go to Classora
        </a>
      </div>
    )
  }
  return (
    <AppContext.Provider value={{ ...parent, tenant: state.tenant }}>
      <Outlet />
    </AppContext.Provider>
  )
}
