import { useEffect, useState, type FormEvent } from "react"
import { useLocation, useParams } from "react-router"
import { Link, Navigate, useNavigate, useTenantBase, useTenantSlug } from "./tenant-router"
import { APP_HOST, ApiError, api, auth, errorMessage, hasSession } from "./api"
import { tenantApi } from "./tenant"
import { ArrowRight, Check, ChevronRight, Users } from "lucide-react"
import { PasswordField, passwordProblem } from "./password"
import { refreshPlatform } from "./platform-store"
import { Badge, Button, Icon, Logo, TeacherBrand, homeFor, useApp, type Role } from "./ui"

export function CoursePage() {
  const { id } = useParams()
  const { tenant } = useApp()
  const courses = tenant.courses ?? []
  const course = courses.find((item) => item.id === id) || courses[0]
  if (!course) return <Navigate replace to="/" />
  return (
    <main className="course-detail">
      <div className="detail-breadcrumb">
        <Link to="/">Home</Link>
        <ChevronRight size={14} />
        <span>Courses</span>
      </div>
      <div className="detail-grid">
        <section>
          <Badge tone="brand">{course.board}</Badge>
          <h1>{course.title}</h1>
          <p className="detail-lead">
            Build a strong foundation through concept-driven classes, guided
            practice and weekly assessments.
          </p>
          <div className="detail-facts">
            <div>
              <Icon name="CalendarDays" />
              <span>
                <small>Schedule</small>
                <strong>{course.schedule}</strong>
              </span>
            </div>
            <div>
              <Icon name="Users" />
              <span>
                <small>Batch size</small>
                <strong>Maximum 15 students</strong>
              </span>
            </div>
            <div>
              <Icon name="MapPin" />
              <span>
                <small>Mode</small>
                <strong>In-person + online support</strong>
              </span>
            </div>
          </div>
          <h2>What you’ll learn</h2>
          <div className="learn-grid">
            {[
              "Complete board syllabus",
              "Weekly chapter tests",
              "Doubt-clearing sessions",
              "Revision & mock exams",
              "Parent progress reports",
              "Digital notes and homework",
            ].map((item) => (
              <span key={item}>
                <Check size={15} />
                {item}
              </span>
            ))}
          </div>
        </section>
        <aside className="enrol-card">
          <span>Monthly fee</span>
          <strong>
            {course.fee}
            <small>/ month</small>
          </strong>
          <p>
            Includes classes, tests, digital notes and parent progress reports.
          </p>
          <Link to={`/signup?batch=${course.id}`} className="btn btn-primary btn-large">
            Request to join <ArrowRight size={17} />
          </Link>
          <small>
            <Users size={14} /> {course.seats == null ? "Seats available" : `Only ${course.seats} seats available`}
          </small>
        </aside>
      </div>
    </main>
  )
}

type Membership = {
  id: string
  role: "teacher" | "staff" | "student"
  status: "pending" | "active" | "blocked" | "left"
} | null

type MeResponse = {
  user: { id: string; name: string; email: string | null; phone: string | null; isPlatformAdmin: boolean }
  membership: Membership
  tenants: { role: string; status: string; tenant: { name: string; slug: string; url: string } }[]
}

const toE164 = (phone: string) => `+91${phone.replace(/\D/g, "").slice(-10)}`
const phoneOk = (phone: string) => /^[6-9]\d{9}$/.test(phone.replace(/\D/g, "").slice(-10))
const emailOk = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)

/** After signing in: where does this user belong on THIS teacher's site? */
function useEnterTenant() {
  const { login, toast } = useApp()
  const navigate = useNavigate()
  const slug = useTenantSlug()!
  const base = useTenantBase()
  const location = useLocation()
  const from = (location.state as { from?: string } | null)?.from

  return async (): Promise<{ outcome: "entered" } | { outcome: "pending" | "none" | "blocked"; name: string }> => {
    const me = await tenantApi<MeResponse>(slug, "GET", "/auth/me")
    const m = me.membership
    const name = me.user.name
    if (!m || m.status === "left") return { outcome: "none", name }
    if (m.status === "blocked") return { outcome: "blocked", name }
    if (m.status === "pending") return { outcome: "pending", name }
    // Old parent accounts (parents were removed): no portal to open.
    if ((m.role as string) === "parent") return { outcome: "none", name }
    const role: Role = m.role === "teacher" || m.role === "staff" ? "teacher" : m.role
    login(role, name, slug)
    toast(`Welcome, ${name.split(" ")[0] || "back"}!`)
    const home = homeFor(role) // "/admin" or "/app" (slug-prefixed by the router wrapper)
    const target = from && from.startsWith(`${base}${home}`) ? from : home
    navigate(target, { replace: true })
    return { outcome: "entered" }
  }
}

type StaffChoice = { role: string; tenant: { name: string; slug: string } }
type PlatformOutcome =
  | { kind: "choose"; items: StaffChoice[] }
  | { kind: "student"; items: StaffChoice[] }
  | { kind: "pending" }
  | { kind: "none" }

/**
 * Sign in / sign up.
 *  - platform (/platform/login): super admin, institute owners, teachers and staff.
 *    Students are sent to their institute's own page.
 *  - institute page (/:slug/login, /:slug/signup): students (teachers may
 *    also sign in here). Sign-up verifies the EMAIL with a 6-digit code.
 * Sign-in works with a password or an emailed code.
 */
export function AuthPage({
  signup = false,
  platform = false,
}: {
  signup?: boolean
  platform?: boolean
}) {
  const [step, setStep] = useState<1 | 2>(1)
  const [mode, setMode] = useState<"password" | "code">("password")
  const [identifier, setIdentifier] = useState("")
  const [name, setName] = useState("")
  const [email, setEmail] = useState("")
  const [phone, setPhone] = useState("")
  const [password, setPassword] = useState("")
  const [confirm, setConfirm] = useState("")
  const [otp, setOtp] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [resendIn, setResendIn] = useState(0)
  const [waiting, setWaiting] = useState<null | { kind: "pending" | "none" | "blocked"; name: string }>(null)
  const [platformOutcome, setPlatformOutcome] = useState<PlatformOutcome | null>(null)
  const [batchId, setBatchId] = useState(() => new URLSearchParams(window.location.search).get("batch") ?? "")
  const [note, setNote] = useState("")
  const { login, toast, tenant } = useApp()
  const navigate = useNavigate()
  const location = useLocation()
  const from = (location.state as { from?: string } | null)?.from
  const slug = useTenantSlug()
  const enterTenant = useEnterTenant()
  const codeEmail = (signup ? email : identifier).trim().toLowerCase()
  const usingCode = signup || mode === "code"

  useEffect(() => {
    if (resendIn <= 0) return
    const t = window.setTimeout(() => setResendIn((s) => s - 1), 1000)
    return () => window.clearTimeout(t)
  }, [resendIn])

  const run = async (fn: () => Promise<void>) => {
    setError("")
    setBusy(true)
    try {
      await fn()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const sendCode = async () => {
    if (!emailOk(codeEmail)) throw new Error("Enter a valid email address.")
    await auth.requestEmailOtp(codeEmail, platform ? undefined : slug)
    setResendIn(30)
  }

  const afterAuth = async () => {
    const r = await enterTenant()
    if (r.outcome !== "entered") setWaiting({ kind: r.outcome, name: r.name })
  }

  /** /platform/login: send each kind of account to the right place. */
  const afterPlatformAuth = async (isPlatformAdmin: boolean) => {
    if (isPlatformAdmin) {
      login("platform", "Platform Admin")
      void refreshPlatform()
      toast("Welcome back. You’re signed in.")
      navigate(from?.startsWith("/platform") ? from : homeFor("platform"), { replace: true })
      return
    }
    const me = await api<MeResponse>("GET", "/auth/me")
    const team = me.tenants.filter((t) => (t.role === "teacher" || t.role === "staff") && t.status === "active")
    if (team.length === 1) {
      login("teacher", me.user.name, team[0].tenant.slug)
      toast(`Welcome, ${me.user.name.split(" ")[0] || "back"}!`)
      navigate(`/${team[0].tenant.slug}/admin`, { replace: true })
      return
    }
    if (team.length > 1) return setPlatformOutcome({ kind: "choose", items: team })
    const learner = me.tenants.filter((t) => t.role === "student")
    // Not a teacher anywhere: don't keep a session on the console.
    const apps = await api<{ items: { status: string }[] }>("GET", "/teacher-signup/applications").catch(() => ({ items: [] }))
    if (apps.items.some((a) => a.status === "pending" || a.status === "rejected")) {
      setPlatformOutcome({ kind: "pending" })
      return
    }
    await auth.logout()
    setPlatformOutcome(learner.length ? { kind: "student", items: learner } : { kind: "none" })
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    void run(async () => {
      // ── Sign-up (students on an institute page) ──
      if (signup) {
        if (step === 1) {
          if (!emailOk(codeEmail)) throw new Error("Enter a valid email address.")
          if (phone.trim() && !phoneOk(phone)) throw new Error("Enter a valid 10-digit contact number, or leave it empty.")
          const problem = passwordProblem(password, confirm)
          if (problem) throw new Error(problem)
          await sendCode()
          setStep(2)
          return
        }
        await auth.verifyEmailOtp(codeEmail, otp, name.trim(), slug)
        try {
          await auth.setPassword(password)
        } catch (e) {
          // This email already had an account with a password: keep it.
          if (!(e instanceof ApiError && e.code === "CURRENT_PASSWORD_INVALID")) throw e
          toast("You already had a Classora account. Use your existing password next time.")
        }
        await tenantApi(slug!, "POST", "/membership/join", {
          role: "student",
          displayName: name.trim(),
          batchId: batchId || undefined,
          note: note.trim() || undefined,
          contactPhone: phone.trim() ? toE164(phone) : undefined,
        })
        await afterAuth()
        return
      }

      // ── Sign-in with an emailed code ──
      if (mode === "code") {
        if (step === 1) {
          await sendCode()
          setStep(2)
          return
        }
        const { user } = await auth.verifyEmailOtp(codeEmail, otp, undefined, platform ? undefined : slug)
        if (platform) await afterPlatformAuth(user.isPlatformAdmin)
        else await afterAuth()
        return
      }

      // ── Sign-in with a password ──
      const { user } = await auth.passwordLogin(identifier.trim(), password)
      if (platform) await afterPlatformAuth(user.isPlatformAdmin)
      else await afterAuth()
    })
  }

  // ── /platform/login results ──
  if (platform && platformOutcome) {
    return (
      <div className="standalone-card">
        <Logo dark to="/" />
        {platformOutcome.kind === "choose" && (
          <>
            <h1>Choose an institute</h1>
            <p>You work with more than one institute.</p>
            <div className="approval-list">
              {platformOutcome.items.map((c) => (
                <button
                  key={c.tenant.slug}
                  className="join-teacher"
                  onClick={() => {
                    login("teacher", "", c.tenant.slug)
                    navigate(`/${c.tenant.slug}/admin`, { replace: true })
                  }}
                >
                  <span className="teacher-monogram">{c.tenant.name.slice(0, 2).toUpperCase()}</span>
                  <span>
                    <strong>{c.tenant.name}</strong>
                    <small>
                      {APP_HOST}/{c.tenant.slug} · {c.role}
                    </small>
                  </span>
                </button>
              ))}
            </div>
          </>
        )}
        {platformOutcome.kind === "student" && (
          <>
            <Badge tone="warning">Students</Badge>
            <h1>Sign in on your institute’s page</h1>
            <p>This page is for institute owners, teachers and staff. Use your institute’s own link:</p>
            <div className="approval-list">
              {platformOutcome.items.map((c) => (
                <Link key={c.tenant.slug} to={`/${c.tenant.slug}/login`} className="join-teacher">
                  <span className="teacher-monogram">{c.tenant.name.slice(0, 2).toUpperCase()}</span>
                  <span>
                    <strong>{c.tenant.name}</strong>
                    <small>
                      {APP_HOST}/{c.tenant.slug}
                    </small>
                  </span>
                </Link>
              ))}
            </div>
          </>
        )}
        {platformOutcome.kind === "pending" && (
          <>
            <Badge tone="warning">Waiting for approval</Badge>
            <h1>Your institute isn’t approved yet</h1>
            <p>We’ll email you as soon as it’s approved. You can check the status any time.</p>
            <Link to="/teacher-signup" className="btn btn-primary full-button">
              Check my application
            </Link>
          </>
        )}
        {platformOutcome.kind === "none" && (
          <>
            <h1>No institute yet</h1>
            <p>This account isn’t a teacher or staff member anywhere. Students sign in on their institute’s page (for example {APP_HOST}/yourinstitute).</p>
            <Link to="/teacher-signup" className="btn btn-primary full-button">
              Register your institute
            </Link>
          </>
        )}
        <button className="link-button" onClick={() => setPlatformOutcome(null)}>
          Use another account
        </button>
      </div>
    )
  }

  // ── Pending / not-a-member screen (institute page) ──
  if (waiting && !platform) {
    const first = tenant.name.split(" ")[0]
    return (
      <div className="standalone-card">
        <TeacherBrand />
        <div className="join-illustration">
          <Users size={34} />
        </div>
        {waiting.kind === "pending" && (
          <>
            <Badge tone="warning">Waiting for approval</Badge>
            <h1>Request sent to {first}</h1>
            <p>
              Thanks{waiting.name ? `, ${waiting.name.split(" ")[0]}` : ""}! {tenant.name} will review your request.
              You can sign in as soon as it’s approved.
            </p>
          </>
        )}
        {waiting.kind === "none" && (
          <>
            <Badge tone="brand">Not joined yet</Badge>
            <h1>Join {first}’s classes?</h1>
            <p>Your account isn’t part of {tenant.title} yet. Send a request to join.</p>
            <Button className="full-button" icon="ArrowRight" disabled={busy} onClick={() => void run(async () => {
              await tenantApi(slug!, "POST", "/membership/join", { role: "student" })
              await afterAuth()
            })}>
              Send join request
            </Button>
          </>
        )}
        {waiting.kind === "blocked" && (
          <>
            <Badge tone="danger">Access removed</Badge>
            <h1>You can’t access this institute</h1>
            <p>Please contact {tenant.name} if you think this is a mistake.</p>
          </>
        )}
        {error && <small className="field-error">{error}</small>}
        {waiting.kind === "pending" && (
          <Button variant="secondary" className="full-button" icon="RefreshCw" disabled={busy} onClick={() => void run(afterAuth)}>
            {busy ? "Checking…" : "Check again"}
          </Button>
        )}
        <Link to="/">Back to {tenant.title}</Link>
      </div>
    )
  }

  return (
    <div className="auth-shell">
      <div className="auth-brand">
        {platform ? <Logo dark to="/" /> : <TeacherBrand />}
      </div>
      <div className="auth-grid">
        <section className="auth-intro">
          <Badge tone="brand">
            {platform ? "Institutes & teachers" : "Secure learning portal"}
          </Badge>
          <h1>
            {platform
              ? "Run your institute."
              : signup
                ? `Join ${tenant.name.split(" ")[0]}’s classes.`
                : `Welcome to ${tenant.title}.`}
          </h1>
          <p>
            {platform
              ? "For institute owners, teachers, staff and the Classora team. Students sign in on their institute’s own page."
              : "Classes, attendance, fees, tests and study materials, all in one simple app."}
          </p>
          <div className="auth-points">
            {[
              ["ShieldCheck", "Email verified with a one-time code"],
              ["Users", platform ? "Owners, teachers and staff" : "One account, multiple teachers"],
              ["Languages", "English today. Hindi & Bengali ready."],
            ].map(([i, t]) => (
              <span key={t}>
                <Icon name={i} />
                {t}
              </span>
            ))}
          </div>
        </section>
        <section className="auth-card">
          <span className="eyebrow">
            {step === 2 ? "Check your email" : signup ? "Create your account" : "Sign in"}
          </span>
          <h2>
            {step === 2
              ? "Enter the 6-digit code"
              : signup
                ? "A few details to begin"
                : platform
                  ? "Owners, teachers and staff"
                  : "Students"}
          </h2>
          <p>
            {step === 2
              ? `We emailed a code to ${codeEmail}. Check your inbox and spam folder. It expires in 10 minutes.`
              : signup
                ? "We’ll email you a code to verify your address."
                : mode === "code"
                  ? "We’ll email you a one-time code. No password needed."
                  : "Use the email and password you registered with."}
          </p>
          {!signup && step === 1 && (
            <div className="role-tabs two-tabs">
              <button type="button" className={mode === "password" ? "active" : ""} onClick={() => setMode("password")}>
                Password
              </button>
              <button type="button" className={mode === "code" ? "active" : ""} onClick={() => setMode("code")}>
                Email me a code
              </button>
            </div>
          )}
          <form onSubmit={submit}>
            {step === 1 && !signup && (
              <>
                <label>
                  {mode === "code" ? "Email address" : platform ? "Email address" : "Email (or phone)"}
                  <input
                    required
                    type={mode === "code" ? "email" : "text"}
                    autoComplete="username"
                    placeholder="you@example.com"
                    value={identifier}
                    onChange={(event) => setIdentifier(event.target.value)}
                  />
                </label>
                {mode === "password" && <PasswordField label="Password" value={password} onChange={setPassword} placeholder="Enter your password" />}
              </>
            )}
            {step === 1 && signup && (
              <>
                <label>
                  Full name
                  <input required placeholder="Enter your full name" value={name} onChange={(e) => setName(e.target.value)} />
                </label>
                <label>
                  Email address
                  <input required type="email" autoComplete="email" placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
                </label>
                <label>
                  Contact number (optional)
                  <div className="phone-input">
                    <span>+91</span>
                    <input
                      inputMode="numeric"
                      autoComplete="tel-national"
                      placeholder="98765 43210"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value.replace(/[^\d ]/g, ""))}
                    />
                  </div>
                </label>
                {(tenant.courses?.length ?? 0) > 0 && (
                  <label>
                    Preferred batch
                    <select value={batchId} onChange={(e) => setBatchId(e.target.value)}>
                      <option value="">Not sure yet. Let {tenant.name.split(" ")[0]} decide</option>
                      {tenant.courses!.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.title} · {c.schedule}
                          {c.seats === 0 ? " (full)" : ""}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label>
                  Note for {tenant.name.split(" ")[0]} (optional)
                  <textarea
                    rows={3}
                    maxLength={500}
                    placeholder="e.g. Class 10 CBSE, need help with algebra"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                  />
                </label>
                <PasswordField label="Password" value={password} onChange={setPassword} placeholder="At least 8 characters" autoComplete="new-password" />
                <PasswordField label="Confirm password" value={confirm} onChange={setConfirm} placeholder="Re-enter your password" autoComplete="new-password" />
              </>
            )}
            {step === 2 && (
              <>
                <label>
                  Verification code
                  <input
                    className="otp-input"
                    autoFocus
                    required
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={otp}
                    onChange={(e) => setOtp(e.target.value.replace(/\D/g, ""))}
                  />
                </label>
                <small className="demo-hint">
                  Wrong email?{" "}
                  <button type="button" className="link-button" onClick={() => setStep(1)}>
                    Edit
                  </button>
                  {" · "}
                  <button
                    type="button"
                    className="link-button"
                    disabled={resendIn > 0 || busy}
                    onClick={() => void run(async () => {
                      await sendCode()
                      toast("New code sent")
                    })}
                  >
                    {resendIn > 0 ? `Resend in ${resendIn}s` : "Resend code"}
                  </button>
                </small>
              </>
            )}
            {error && <small className="field-error">{error}</small>}
            <Button type="submit" className="full-button" icon="ArrowRight" disabled={busy}>
              {busy
                ? "Please wait…"
                : step === 2
                  ? signup
                    ? "Verify & join"
                    : "Verify & sign in"
                  : usingCode
                    ? "Email me a code"
                    : "Sign in"}
            </Button>
          </form>
          {!platform && (
            <small className="demo-hint center">
              {signup ? (
                <>Already registered? <Link to="/login">Sign in</Link></>
              ) : (
                <>New student? <Link to="/signup">Create an account</Link></>
              )}
            </small>
          )}
          {platform && (
            <div className="teacher-register-prompt">
              <span>New to Classora?</span>
              <Link to="/teacher-signup">
                Register your institute <ArrowRight size={14} />
              </Link>
            </div>
          )}
          <small className="terms">
            By continuing, you agree to the Terms and Privacy Policy.
          </small>
        </section>
      </div>
    </div>
  )
}

/** /:slug/join — a signed-in user asks to join this teacher (links shared by teachers). */
export function JoinPage() {
  const { toast, tenant, session } = useApp()
  const slug = useTenantSlug()!
  const enterTenant = useEnterTenant()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [sent, setSent] = useState(false)
  if (!session && !hasSession()) return <Navigate replace to="/signup" />
  return (
    <div className="standalone-card">
      <TeacherBrand />
      <div className="join-illustration">
        <Users size={34} />
      </div>
      <Badge tone="brand">{sent ? "Request sent" : "Invitation"}</Badge>
      <h1>{sent ? `Waiting for ${tenant.name.split(" ")[0]}` : `Join ${tenant.name.split(" ")[0]}’s classes?`}</h1>
      <p>
        {sent
          ? "You’ll be able to sign in as soon as your request is approved."
          : "You’ll be able to access classes, materials, attendance and fee updates from this teacher."}
      </p>
      <div className="join-teacher">
        <span className="teacher-monogram">{tenant.shortName}</span>
        <span>
          <strong>{tenant.title}</strong>
          <small>
            {tenant.subject}
            {tenant.location ? ` · ${tenant.location}` : ""}
          </small>
        </span>
      </div>
      {error && <small className="field-error">{error}</small>}
      {!sent && (
        <Button
          className="full-button"
          icon="ArrowRight"
          disabled={busy}
          onClick={async () => {
            setBusy(true)
            setError("")
            try {
              await tenantApi(slug, "POST", "/membership/join", { role: "student" })
              const r = await enterTenant()
              if (r.outcome !== "entered") {
                setSent(true)
                toast(`Request sent to ${tenant.name}`)
              }
            } catch (e) {
              setError(errorMessage(e))
            } finally {
              setBusy(false)
            }
          }}
        >
          Send join request
        </Button>
      )}
      <Link to="/">Back to {tenant.title}</Link>
    </div>
  )
}

/**
 * /login on the main site: sign in once, then go to your teacher's site.
 * One institute → straight there. Several → pick one.
 */
export function FindMyClassPage() {
  const [identifier, setIdentifier] = useState("")
  const [password, setPassword] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [choices, setChoices] = useState<MeResponse["tenants"] | null>(null)
  const navigate = useNavigate()

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setError("")
    setBusy(true)
    try {
      const { user } = await auth.passwordLogin(identifier.trim(), password)
      if (user.isPlatformAdmin) {
        navigate("/platform/login")
        return
      }
      const me = await api<MeResponse>("GET", "/auth/me")
      const list = me.tenants.filter((t) => t.status === "active" || t.status === "pending")
      if (list.length === 1) navigate(`/${list[0].tenant.slug}/login`)
      else setChoices(list)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="auth-shell">
      <div className="auth-brand">
        <Logo dark to="/" />
      </div>
      <div className="auth-grid">
        <section className="auth-intro">
          <Badge tone="brand">Classora</Badge>
          <h1>Find your class.</h1>
          <p>Teachers and students: sign in and we’ll take you to your teacher’s page.</p>
        </section>
        <section className="auth-card">
          {choices ? (
            <>
              <span className="eyebrow">Your institutes</span>
              <h2>{choices.length ? "Choose where to go" : "No institutes yet"}</h2>
              {choices.length === 0 && <p>Open your teacher’s link (for example {APP_HOST}/yourteacher) to join.</p>}
              <div className="approval-list">
                {choices.map((c) => (
                  <Link key={c.tenant.slug} to={`/${c.tenant.slug}/login`} className="join-teacher">
                    <span className="teacher-monogram">{c.tenant.name.slice(0, 2).toUpperCase()}</span>
                    <span>
                      <strong>{c.tenant.name}</strong>
                      <small>
                        {APP_HOST}/{c.tenant.slug} · {c.role}
                        {c.status === "pending" ? " (pending)" : ""}
                      </small>
                    </span>
                  </Link>
                ))}
              </div>
            </>
          ) : (
            <>
              <span className="eyebrow">Sign in</span>
              <h2>Welcome back</h2>
              <p>Use the phone number or email and password you registered with.</p>
              <form onSubmit={submit}>
                <label>
                  Phone number or email
                  <input required autoComplete="username" value={identifier} onChange={(e) => setIdentifier(e.target.value)} />
                </label>
                <PasswordField label="Password" value={password} onChange={setPassword} />
                {error && <small className="field-error">{error}</small>}
                <Button type="submit" className="full-button" icon="ArrowRight" disabled={busy}>
                  {busy ? "Please wait…" : "Continue"}
                </Button>
              </form>
              <div className="teacher-register-prompt">
                <span>Teaching? Get your own page.</span>
                <Link to="/teacher-signup">
                  Register as a Teacher <ArrowRight size={14} />
                </Link>
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  )
}

export function NotFound() {
  return (
    <div className="not-found">
      <Logo dark />
      <strong>404</strong>
      <h1>This page took a wrong turn.</h1>
      <p>The page you’re looking for doesn’t exist or may have moved.</p>
      <Link to="/" className="btn btn-primary">
        Back to home <ArrowRight size={16} />
      </Link>
    </div>
  )
}
