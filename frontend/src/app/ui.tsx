import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ComponentType,
  type ReactNode,
} from "react"
import { InstallAppButton } from "./pwa"
import { Outlet, useLocation, useRouteError } from "react-router"
import { Link, Navigate, NavLink, useNavigate, useTenantSlug } from "./tenant-router"
import * as Icons from "./icons"
import { setPlatformErrorReporter, usePlatform } from "./platform-store"
import { api, auth, hasSession, onAuthChange } from "./api"
import { adminNav, adminNavAccess, appNav, classoraBrand, type Permission, type Tenant } from "./data"

export type Role = "student" | "teacher" | "platform"
type Session = {
  role: Role
  name: string
  /** Teacher site this session belongs to (tenant roles only). */
  slug?: string
} | null
type AppContextValue = {
  session: Session
  tenant: Tenant
  login: (role: Role, name?: string, slug?: string) => void
  logout: () => void
  toast: (message: string) => void
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase() || "?"

function greetingNow() {
  const h = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "numeric", hourCycle: "h23" }).format(new Date()))
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening"
}

export function homeFor(role: Role) {
  return role === "teacher"
    ? "/admin"
    : role === "platform"
      ? "/platform/teachers"
      : "/app"
}

export const AppContext = createContext<AppContextValue | null>(null)

export function AppProvider() {
  const tenant = classoraBrand
  const [session, setSession] = useState<Session>(() => {
    try {
      const saved = JSON.parse(
        localStorage.getItem("classora-session") || "null",
      )
      if (!saved || !["student", "teacher", "platform"].includes(saved.role)) return null
      // Every area is backed by the real API now: no tokens, no session.
      if (!hasSession()) return null
      return saved
    } catch {
      return null
    }
  })
  const [message, setMessage] = useState("")

  useEffect(() => {
    const root = document.documentElement
    root.style.setProperty("--brand", tenant.color)
    root.style.setProperty("--brand-dark", tenant.colorDark)
    root.style.setProperty("--brand-soft", tenant.colorSoft)
    document.title = tenant.slug ? `${tenant.title} · Classora` : "Classora"
  }, [tenant])

  const login = (role: Role, realName?: string, slug?: string) => {
    const next = {
      role,
      slug,
      name: realName ||
        (role === "teacher"
          ? tenant.name
          : role === "platform"
            ? "Platform Admin"
            : ""),
    }
    setSession(next)
    localStorage.setItem("classora-session", JSON.stringify(next))
  }
  const logout = () => {
    setSession(null)
    localStorage.removeItem("classora-session")
    void auth.logout()
  }
  const toast = (value: string) => {
    setMessage(value)
    window.setTimeout(() => setMessage(""), 2600)
  }

  useEffect(() => {
    setPlatformErrorReporter((m) => {
      setMessage(m)
      window.setTimeout(() => setMessage(""), 4000)
    })
    // Refresh token expired/revoked → sign the console out.
    return onAuthChange((signedIn) => {
      if (signedIn) return
      setSession(() => {
        localStorage.removeItem("classora-session")
        return null
      })
    })
  }, [])

  return (
    <AppContext.Provider value={{ session, tenant, login, logout, toast }}>
      <Outlet />
      {message && (
        <div className="toast">
          <Icons.CircleCheck size={18} />
          {message}
        </div>
      )}
    </AppContext.Provider>
  )
}

export function useApp() {
  const context = useContext(AppContext)
  if (!context) throw new Error("useApp must be used in AppProvider")
  return context
}

export function Icon({
  name,
  size = 19,
  className = "",
}: {
  name: string
  size?: number
  className?: string
}) {
  const Component =
    (Icons as unknown as Record<string, ComponentType<{
      size?: number
      className?: string
    }>>)[name] || Icons.Circle
  return <Component size={size} className={className} />
}

export function Logo({
  dark = false,
  compact = false,
  to = "/",
}: {
  dark?: boolean
  compact?: boolean
  to?: string
}) {
  return (
    <Link to={to} className={`logo ${dark ? "logo-dark" : ""}`}>
      <span className="logo-mark">
        <span>C</span>
      </span>
      {!compact && <span>classora</span>}
    </Link>
  )
}

export function TeacherBrand({ compact = false }: { compact?: boolean }) {
  const { tenant } = useApp()
  return (
    <Link to="/" className="teacher-brand">
      {tenant.logoUrl ? (
        <img className="teacher-logo" src={tenant.logoUrl} alt={`${tenant.title} logo`} />
      ) : (
        <span className="teacher-monogram">{tenant.shortName}</span>
      )}
      {!compact && (
        <span>
          <strong>{tenant.title}</strong>
          <small>{tenant.subject}</small>
        </span>
      )}
    </Link>
  )
}

export function Button({
  children,
  variant = "primary",
  icon,
  onClick,
  type = "button",
  className = "",
  disabled = false,
}: {
  children: ReactNode
  variant?: "primary" | "secondary" | "ghost" | "danger"
  icon?: string
  onClick?: () => void
  type?: "button" | "submit"
  className?: string
  disabled?: boolean
}) {
  return (
    <button
      type={type}
      disabled={disabled}
      aria-busy={disabled || undefined}
      onClick={onClick}
      className={`btn btn-${variant} ${className}`}
    >
      {children}
      {icon && <Icon name={icon} size={16} />}
    </button>
  )
}

export function Badge({
  children,
  tone = "neutral",
}: {
  children: ReactNode
  tone?: "neutral" | "success" | "warning" | "brand" | "danger"
}) {
  return <span className={`badge badge-${tone}`}>{children}</span>
}

export function Avatar({
  initials,
  color = "#e7e4ff",
  size = "md",
}: {
  initials: string
  color?: string
  size?: "sm" | "md" | "lg"
}) {
  return (
    <span className={`avatar avatar-${size}`} style={{ background: color }}>
      {initials}
    </span>
  )
}

export function StatCard({
  label,
  value,
  detail,
  icon,
  tone = "brand",
}: {
  label: string
  value: string
  detail: string
  icon: string
  tone?: string
}) {
  return (
    <div className="stat-card">
      <span className={`stat-icon stat-${tone}`}>
        <Icon name={icon} size={20} />
      </span>
      <div>
        <p>{label}</p>
        <strong>{value}</strong>
        <small>{detail}</small>
      </div>
    </div>
  )
}

export function PageHeader({
  eyebrow,
  title,
  description,
  action,
}: {
  eyebrow?: string
  title: string
  description?: string
  action?: ReactNode
}) {
  return (
    <div className="page-header">
      <div>
        {eyebrow && <span className="eyebrow">{eyebrow}</span>}
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {action && <div className="page-actions">{action}</div>}
    </div>
  )
}

export function EmptyState({
  icon,
  title,
  text,
  action,
}: {
  icon: string
  title: string
  text: string
  action?: string
}) {
  const { toast } = useApp()
  return (
    <div className="empty-state">
      <span>
        <Icon name={icon} size={24} />
      </span>
      <h3>{title}</h3>
      <p>{text}</p>
      {action && (
        <Button onClick={() => toast(`${action} opened`)}>{action}</Button>
      )}
    </div>
  )
}

export function PublicLayout() {
  const [open, setOpen] = useState(false)
  const { hash, pathname } = useLocation()
  useEffect(() => {
    setOpen(false)
    if (hash) {
      requestAnimationFrame(() =>
        document.getElementById(hash.slice(1))?.scrollIntoView({
          behavior: "smooth",
        }),
      )
    } else {
      window.scrollTo(0, 0)
    }
  }, [hash, pathname])
  return (
    <div className="public-shell">
      <header className="public-header">
        <div className="public-nav">
          <TeacherBrand />
          <nav className={open ? "open" : ""}>
            <Link to="/#about">About</Link>
            <Link to="/#courses">Courses</Link>
            <Link to="/#results">Results</Link>
            <Link to="/#contact">Contact</Link>
          </nav>
          <div className="nav-actions">
            <Link className="login-link" to="/login">
              Log in
            </Link>
            <Link className="btn btn-primary" to="/signup">
              Join classes <Icons.ArrowUpRight size={16} />
            </Link>
          </div>
          <button
            className="menu-button"
            onClick={() => setOpen(!open)}
            aria-label="Toggle menu"
          >
            <Icon name={open ? "X" : "Menu"} />
          </button>
        </div>
      </header>
      <Outlet />
    </div>
  )
}

function SideLink({
  item,
  onClick,
}: {
  item: readonly [string, string, string]
  onClick?: () => void
}) {
  return (
    <NavLink
      onClick={onClick}
      to={item[1]}
      className={({ isActive }) =>
        isActive ? "side-link active" : "side-link"
      }
    >
      <Icon name={item[2]} />
      <span>{item[0]}</span>
    </NavLink>
  )
}

function AccountMenu({ admin = false }: { admin?: boolean }) {
  const { session, tenant, logout } = useApp()
  const navigate = useNavigate()
  return (
    <button
      className="account-chip"
      onClick={() => {
        logout()
        navigate("/login")
      }}
    >
      <Avatar
        initials={initials(session?.name || (admin ? tenant.name : "?"))}
        size="sm"
        color={admin ? "#d8f2eb" : "#e7e4ff"}
      />
      <span>
        <strong>
          {session?.name || (admin ? tenant.name : "My account")}
        </strong>
        <small>
          {admin ? "Teacher account" : "Student account"} · Sign out
        </small>
      </span>
      <Icon name="LogOut" size={15} />
    </button>
  )
}

export function AppLayout() {
  const [mobileOpen, setMobileOpen] = useState(false)
  const { tenant, session } = useApp()
  const location = useLocation()
  useEffect(() => setMobileOpen(false), [location.pathname])
  const bottom = [appNav[0], appNav[1], appNav[2], appNav[3]]
  return (
    <div className="dashboard-shell">
      <aside
        className={`sidebar app-sidebar ${mobileOpen ? "mobile-open" : ""}`}
      >
        <div className="side-top">
          <TeacherBrand />
          <button className="close-mobile" onClick={() => setMobileOpen(false)}>
            <Icon name="X" />
          </button>
        </div>
        <Link to="/app/teachers" className="teacher-switch">
          <span className="mini-monogram">{tenant.shortName}</span>
          <span>
            <small>Learning with</small>
            <strong>
              {tenant.name.split(" ")[0]} {tenant.name.split(" ")[1]}
            </strong>
          </span>
          <Icon name="ChevronsUpDown" size={15} />
        </Link>
        <nav className="side-nav">
          {appNav.map((item) => (
            <SideLink key={item[1]} item={item} />
          ))}
        </nav>
        <div className="side-footer">
          <AccountMenu />
        </div>
      </aside>
      <main className="dashboard-main">
        <header className="topbar">
          <button className="mobile-menu" onClick={() => setMobileOpen(true)}>
            <Icon name="Menu" />
          </button>
          <div className="topbar-brand">
            <span className="mini-monogram">{tenant.shortName}</span>
            <strong>
              {tenant.name.split(" ")[0]} {tenant.name.split(" ")[1]}
            </strong>
          </div>
          <div className="topbar-actions">
            <InstallAppButton className="topbar-install" />
            <Link className="icon-button" to="/app/notices" aria-label="Notices">
              <Icon name="Bell" />
            </Link>
            <Avatar initials={initials(session?.name || "?")} size="sm" />
          </div>
        </header>
        <div className="dashboard-content">
          <Outlet />
        </div>
      </main>
      <nav className="bottom-nav">
        {bottom.map((item) => (
          <SideLink key={item[1]} item={item} />
        ))}
        <button onClick={() => setMobileOpen(true)}>
          <Icon name="Menu" />
          <span>More</span>
        </button>
      </nav>
    </div>
  )
}

// ── Teacher area: what the signed-in member may do (GET /admin/access) ──
export interface AdminAccess {
  isOwner: boolean
  role: "teacher" | "staff"
  permissions: Permission[]
  allBatches: boolean
  batchIds: string[]
  institute: { kind: "individual" | "coaching_center" }
}
type AccessValue = { access: AdminAccess | null; can: (...anyOf: Permission[]) => boolean; loading: boolean }
const AccessContext = createContext<AccessValue>({ access: null, can: () => false, loading: true })
/** Use inside the teacher area to show or hide actions. The server enforces the same rules. */
export const useAdminAccess = () => useContext(AccessContext)

function pathAllowed(access: AdminAccess | null, path: string) {
  if (!access) return false
  const rule = adminNavAccess[path]
  if (rule === undefined || (Array.isArray(rule) && rule.length === 0)) return true
  if (rule === "owner") return access.isOwner
  return rule.some((p) => access.permissions.includes(p))
}

/** "/rahulsir/admin/exams/123" → "/admin/exams" (the nav entry that owns the page). */
function adminSection(pathname: string) {
  const m = pathname.match(/\/admin(\/[^/]+)?/)
  return m ? `/admin${m[1] ?? ""}` : "/admin"
}

export function AdminLayout() {
  const [mobileOpen, setMobileOpen] = useState(false)
  const { tenant, session } = useApp()
  const location = useLocation()
  const slug = useTenantSlug()
  const [access, setAccess] = useState<AdminAccess | null>(null)
  const [accessError, setAccessError] = useState<string | null>(null)
  useEffect(() => setMobileOpen(false), [location.pathname])
  useEffect(() => {
    if (!slug) return
    let alive = true
    api<AdminAccess>("GET", `/t/${slug}/admin/access`)
      .then((a) => alive && setAccess(a))
      .catch((e: Error) => alive && setAccessError(e.message))
    return () => {
      alive = false
    }
  }, [slug])
  const accessValue: AccessValue = {
    access,
    loading: !access && !accessError,
    can: (...anyOf) => Boolean(access && (access.isOwner || anyOf.some((p) => access.permissions.includes(p)))),
  }
  const nav = adminNav.filter((item) => pathAllowed(access, item[1]))
  const section = adminSection(location.pathname)
  const allowed = pathAllowed(access, section)
  return (
    <AccessContext.Provider value={accessValue}>
    <div className="dashboard-shell admin-shell">
      <aside
        className={`sidebar admin-sidebar ${mobileOpen ? "mobile-open" : ""}`}
      >
        <div className="side-top">
          <Logo dark />
          <button className="close-mobile" onClick={() => setMobileOpen(false)}>
            <Icon name="X" />
          </button>
        </div>
        <div className="workspace-title">
          <span className="teacher-monogram">{tenant.shortName}</span>
          <span>
            <small>Workspace</small>
            <strong>{tenant.title}</strong>
          </span>
        </div>
        <nav className="side-nav">
          {nav.map((item) => (
            <SideLink key={item[1]} item={item} />
          ))}
        </nav>
        <div className="side-footer">
          <AccountMenu admin />
        </div>
      </aside>
      <main className="dashboard-main">
        <header className="topbar">
          <button className="mobile-menu" onClick={() => setMobileOpen(true)}>
            <Icon name="Menu" />
          </button>
          <div>
            <strong>
              {greetingNow()}, {(session?.name || tenant.name).split(" ")[0]}
            </strong>
            <small className="topbar-subtitle">
              {new Date().toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", weekday: "long", day: "numeric", month: "long" })}
            </small>
          </div>
          <div className="topbar-actions">
            <InstallAppButton className="topbar-install" />
            <Link className="view-site" to="/">
              <Icon name="ExternalLink" size={15} /> View website
            </Link>
            <button className="icon-button">
              <Icon name="Bell" />
            </button>
            <Avatar initials={tenant.shortName} size="sm" color="#d8f2eb" />
          </div>
        </header>
        <div className="dashboard-content">
          {accessError ? (
            <EmptyState icon="TriangleAlert" title="Couldn’t load your access" text={accessError} />
          ) : !access ? (
            <p className="loading-line">Loading…</p>
          ) : allowed ? (
            <Outlet />
          ) : (
            <EmptyState
              icon="Lock"
              title="You don’t have access to this page"
              text={section === "/admin/team" || section === "/admin/website" || section === "/admin/settings" ? "Only the institute owner can open this." : "Ask the institute owner to give you this permission."}
            />
          )}
        </div>
      </main>
    </div>
    </AccessContext.Provider>
  )
}

const platformNav = [
  ["Teachers", "/platform/teachers", "School"],
  ["Approvals", "/platform/approvals", "UserCheck"],
  ["Domains", "/platform/domains", "Globe"],
  ["File storage", "/platform/storage", "HardDrive"],
  ["Integrations", "/platform/integrations", "Plug"],
  ["Subscriptions", "/platform/subscriptions", "CreditCard"],
  ["Plans", "/platform/plans", "Tags"],
  ["Activity", "/platform/activity", "History"],
  ["Settings", "/platform/settings", "Settings"],
] as const

export function PlatformLayout() {
  const { logout } = useApp()
  const navigate = useNavigate()
  const location = useLocation()
  const [mobileOpen, setMobileOpen] = useState(false)
  const { teachers, owner } = usePlatform()
  const pending = teachers.filter((item) => item.status === "pending").length
  useEffect(() => setMobileOpen(false), [location.pathname])
  return (
    <div className="dashboard-shell admin-shell">
      <aside
        className={`sidebar admin-sidebar ${mobileOpen ? "mobile-open" : ""}`}
      >
        <div className="side-top">
          <Logo dark to="/" />
          <button className="close-mobile" onClick={() => setMobileOpen(false)}>
            <Icon name="X" />
          </button>
        </div>
        <div className="workspace-title">
          <span className="teacher-monogram">C</span>
          <span>
            <small>Platform owner</small>
            <strong>Classora HQ</strong>
          </span>
        </div>
        <nav className="side-nav">
          {platformNav.map(([label, to, icon]) => (
            <NavLink
              key={to}
              to={to}
              className={({ isActive }) =>
                isActive ? "side-link active" : "side-link"
              }
            >
              <Icon name={icon} />
              <span>{label}</span>
              {label === "Approvals" && pending > 0 && (
                <em className="nav-count">{pending}</em>
              )}
            </NavLink>
          ))}
        </nav>
        <div className="side-footer">
          <button
            className="account-chip"
            onClick={() => {
              logout()
              navigate("/platform/login")
            }}
          >
            <Avatar initials="PO" size="sm" color="#e7e4ff" />
            <span>
              <strong>{owner.name}</strong>
              <small>{owner.email}</small>
            </span>
            <Icon name="LogOut" size={15} />
          </button>
        </div>
      </aside>
      <main className="dashboard-main">
        <header className="topbar">
          <button className="mobile-menu" onClick={() => setMobileOpen(true)}>
            <Icon name="Menu" />
          </button>
          <div>
            <strong>Platform console</strong>
            <small className="topbar-subtitle">
              {pending > 0
                ? `${pending} teacher request${pending > 1 ? "s" : ""} waiting`
                : "Everything is up to date"}
            </small>
          </div>
          <div className="topbar-actions">
            <InstallAppButton className="topbar-install" />
            <Link className="view-site" to="/">
              <Icon name="ExternalLink" size={15} /> View marketing site
            </Link>
            <Link className="icon-button" to="/platform/approvals">
              <Icon name="Bell" />
            </Link>
            <Avatar initials="PO" size="sm" color="#e7e4ff" />
          </div>
        </header>
        <div className="dashboard-content">
          <Outlet />
        </div>
      </main>
    </div>
  )
}

export function RequireRole({ roles }: { roles: Role[] }) {
  const { session } = useApp()
  const location = useLocation()
  const slug = useTenantSlug()
  // On a teacher site, the session must belong to THIS site.
  if (slug && session && session.role !== "platform" && session.slug !== slug) {
    return <Navigate replace to="/login" state={{ from: location.pathname }} />
  }
  if (!session) {
    return (
      <Navigate
        replace
        to={
          location.pathname.startsWith("/platform")
            ? "/platform/login"
            : "/login"
        }
        state={{ from: location.pathname }}
      />
    )
  }
  if (!roles.includes(session.role)) {
    return <Navigate replace to={homeFor(session.role)} />
  }
  return <Outlet />
}

export function RouteError() {
  const error = useRouteError()
  const message =
    error instanceof Error ? error.message : "Something unexpected happened."
  return (
    <div className="guard-screen">
      <div className="guard-card">
        <span className="stat-icon stat-warning">
          <Icon name="TriangleAlert" />
        </span>
        <h1>Something went wrong</h1>
        <p>{message}</p>
        <button className="btn btn-primary" onClick={() => window.location.reload()}>
          Reload page
        </button>
        <button
          className="btn btn-ghost"
          onClick={() => {
            try {
              localStorage.removeItem("classora-session")
              localStorage.removeItem("classora-auth")
            } catch {
              /* storage unavailable */
            }
            window.location.assign("/")
          }}
        >
          Sign out and start again
        </button>
        <small>If this keeps happening, sign out and sign in again.</small>
      </div>
    </div>
  )
}
