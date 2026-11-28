import { useEffect, useState, type FormEvent } from "react"
import { useLocation, useParams } from "react-router"
import { Link, Navigate, useNavigate, useTenantBase, useTenantSlug } from "./tenant-router"
import { APP_HOST, ApiError, api, auth, errorMessage, hasSession } from "./api"
import { tenantApi } from "./tenant"
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronRight,
  Play,
  Quote,
  ShieldCheck,
  Sparkles,
  Star,
  Users,
} from "lucide-react"
import { PasswordField, passwordProblem } from "./password"
import { refreshPlatform } from "./platform-store"
import { Badge, Button, Icon, Logo, TeacherBrand, homeFor, useApp, type Role } from "./ui"

/** "Line one\nLine two" → Line one<br/><em>Line two</em> (keeps the hero styling). */
function Headline({ text }: { text: string }) {
  const [first, ...rest] = text.split("\n")
  return (
    <>
      {first}
      {rest.length > 0 && (
        <>
          <br />
          <em>{rest.join(" ")}</em>
        </>
      )}
    </>
  )
}

const DEFAULT_HIGHLIGHTS = [
  { title: "Concept-first teaching", text: "Clear explanations using everyday examples." },
  { title: "Regular practice & tests", text: "Build accuracy and exam confidence." },
  { title: "Personal feedback", text: "Parents stay informed about progress." },
]
const HIGHLIGHT_ICONS = ["BookOpenCheck", "ScanLine", "MessageCircleMore"]

/**
 * A teacher's public page. Everything comes from the teacher's own data
 * (Admin → Website + batches); sections without content are hidden instead of
 * showing made-up numbers or reviews.
 */
export function LandingPage() {
  const { tenant } = useApp()
  const courses = tenant.courses ?? []
  const site = tenant.site ?? {}
  const first = tenant.name.split(" ")[0]
  const headline = site.hero?.headline?.trim() || `${tenant.title}\n${tenant.subject ? `${tenant.subject} coaching` : "Learn with confidence"}`
  const highlights = (site.about?.highlights ?? []).filter((h) => h.title?.trim())
  const shownHighlights = highlights.length ? highlights : DEFAULT_HIGHLIGHTS
  const stats = (site.results?.stats ?? []).filter((s) => s.value?.trim() && s.label?.trim())
  const testimonials = (site.results?.testimonials ?? []).filter((t) => t.quote?.trim())
  const numbers = [
    site.experience && { value: site.experience, label: "Teaching experience" },
    site.studentsTaught && { value: site.studentsTaught, label: "Students taught" },
    courses.length > 0 && { value: String(courses.length), label: courses.length === 1 ? "Batch open" : "Batches open" },
    ...stats.slice(0, 2).map((s) => ({ value: s.value, label: s.label })),
  ].filter(Boolean).slice(0, 4) as { value: string; label: string }[]
  const next = courses.find((c) => c.schedule && c.schedule !== "Schedule on request")
  const whatsapp = site.contact?.whatsapp?.replace(/\D/g, "")

  return (
    <>
      <main>
        <section className="hero">
          <div className="hero-aura aura-one" />
          <div className="hero-aura aura-two" />
          <div className="hero-content">
            <div className="hero-copy">
              {site.hero?.badge?.trim() && (
                <Badge tone="brand">
                  <Sparkles size={13} /> {site.hero.badge}
                </Badge>
              )}
              <h1>
                <Headline text={headline} />
              </h1>
              <p>
                {tenant.tagline ||
                  `Personalised ${tenant.subject || ""} coaching with clear explanations, regular practice, and individual attention.`}
              </p>
              <div className="hero-actions">
                <Link to="/signup" className="btn btn-primary btn-large">
                  Join a batch <ArrowRight size={17} />
                </Link>
                {courses.length > 0 && (
                  <a href="#courses" className="btn btn-secondary btn-large">
                    <Play size={15} fill="currentColor" /> Explore courses
                  </a>
                )}
              </div>
              {site.studentsTaught && (
                <div className="trust-row">
                  <span>
                    <strong>
                      <Users size={14} /> {site.studentsTaught}
                    </strong>
                    <small>students taught{site.experience ? ` · ${site.experience} of teaching` : ""}</small>
                  </span>
                </div>
              )}
            </div>
            <div className="hero-visual">
              <div className="portrait-card">
                <div className="teacher-portrait">
                  <span className="portrait-orbit orbit-one" />
                  <span className="portrait-orbit orbit-two" />
                  <div className="portrait-initials">{tenant.shortName}</div>
                </div>
                <div className="portrait-caption">
                  <div>
                    <strong>{tenant.name}</strong>
                    <span>{tenant.subject}</span>
                  </div>
                  <span className="verified">
                    <Check size={13} /> Verified educator
                  </span>
                </div>
              </div>
              {stats[0] && (
                <div className="floating-card result-card">
                  <span>Results</span>
                  <strong>{stats[0].value}</strong>
                  <small>{stats[0].label}</small>
                </div>
              )}
              {next && (
                <div className="floating-card class-card">
                  <span className="live-dot" /> Classes
                  <div>
                    <strong>{next.title}</strong>
                    <small>{next.schedule}</small>
                  </div>
                  <ChevronRight size={16} />
                </div>
              )}
            </div>
          </div>
        </section>

        {numbers.length > 0 && (
          <section className="numbers-strip">
            {numbers.map((n) => (
              <div key={n.label}>
                <strong>{n.value}</strong>
                <span>{n.label}</span>
              </div>
            ))}
          </section>
        )}

        <section className="section courses-section" id="courses">
          <div className="section-heading">
            <div>
              <span className="eyebrow">Batches</span>
              <h2>
                Choose the right batch
                <br />
                for your goals.
              </h2>
            </div>
            <p>Pick a batch and send a request to join. {first} will confirm your seat.</p>
          </div>
          {courses.length === 0 ? (
            <p className="inline-note">New batches will be announced soon. You can still register and {first} will contact you.</p>
          ) : (
            <div className="course-grid">
              {courses.map((course, index) => (
                <Link key={course.id} to={`/courses/${course.id}`} className="course-card">
                  <div className="course-top">
                    <span className="course-index">{String(index + 1).padStart(2, "0")}</span>
                    <span className="course-arrow">
                      <ArrowUpRight size={18} />
                    </span>
                  </div>
                  <Badge tone={index % 3 === 1 ? "success" : index % 3 === 2 ? "warning" : "brand"}>{course.board}</Badge>
                  <h3>{course.title}</h3>
                  <p className="course-schedule">{course.schedule}</p>
                  <div className="course-footer">
                    <div>
                      <small>Fee</small>
                      <strong>{course.fee}</strong>
                    </div>
                    <span>{course.seats == null ? "Open enrolment" : `${course.seats} seats left`}</span>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </section>

        <section className="section method-section" id="about">
          <div className="method-panel">
            <div className="method-copy">
              <span className="eyebrow light">About {first}</span>
              <h2>
                <Headline text={site.about?.heading?.trim() || "More than a class.\nA complete learning system."} />
              </h2>
              <p>{site.about?.intro?.trim() || "Every lesson is planned around understanding, application, and measurable progress."}</p>
              <div className="method-list">
                {shownHighlights.slice(0, 3).map((h, i) => (
                  <div key={h.title}>
                    <span>
                      <Icon name={HIGHLIGHT_ICONS[i % 3]} />
                    </span>
                    <p>
                      <strong>{h.title}</strong>
                      <small>{h.text}</small>
                    </p>
                  </div>
                ))}
              </div>
            </div>
            <div className="progress-card">
              <span className="progress-label">Meet your teacher</span>
              <div className="progress-student">
                <span>{tenant.shortName}</span>
                <div>
                  <strong>{tenant.name}</strong>
                  <small>{[tenant.subject, tenant.location].filter(Boolean).join(" · ")}</small>
                </div>
              </div>
              {(site.experience || site.studentsTaught) && (
                <div className="progress-bars">
                  {site.experience && (
                    <p>
                      <span>Experience</span>
                      <strong>{site.experience}</strong>
                    </p>
                  )}
                  {site.studentsTaught && (
                    <p>
                      <span>Students taught</span>
                      <strong>{site.studentsTaught}</strong>
                    </p>
                  )}
                </div>
              )}
              {tenant.bio && (
                <div className="teacher-note">
                  <Quote size={16} />
                  <span>
                    <strong>In {first}’s words</strong>
                    <small>{tenant.bio}</small>
                  </span>
                </div>
              )}
            </div>
          </div>
        </section>

        {(testimonials.length > 0 || stats.length > 0) && (
          <section className="section testimonial-section" id="results">
            <span className="eyebrow">Results</span>
            <h2>
              <Headline text={site.results?.heading?.trim() || "Progress you can see.\nConfidence they can feel."} />
            </h2>
            <div className="testimonial-grid">
              {testimonials[0] && (
                <div className="feature-quote">
                  <Quote size={28} />
                  <blockquote>“{testimonials[0].quote}”</blockquote>
                  <div>
                    <span>{testimonials[0].name.split(/\s+/).map((p) => p[0]).join("").slice(0, 2).toUpperCase()}</span>
                    <p>
                      <strong>{testimonials[0].name}</strong>
                      {testimonials[0].role && <small>{testimonials[0].role}</small>}
                    </p>
                  </div>
                </div>
              )}
              <div className="mini-stories">
                {stats.map((s) => (
                  <div key={s.label}>
                    <strong>{s.value}</strong>
                    <span>{s.label}</span>
                  </div>
                ))}
                {testimonials.slice(1, 3).map((t) => (
                  <div key={t.quote}>
                    <ShieldCheck size={26} />
                    <span>
                      “{t.quote}” — {t.name}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </section>
        )}

        <section className="cta-section" id="contact">
          <div>
            <span className="eyebrow light">Contact</span>
            <h2>
              <Headline text={site.contact?.heading?.trim() || "Ready to make the next\nexam your best one?"} />
            </h2>
            <p>{site.contact?.text?.trim() || "Join an upcoming batch or get in touch with any questions."}</p>
          </div>
          <div>
            <Link className="btn btn-light btn-large" to="/signup">
              Join {first}’s classes <ArrowRight size={17} />
            </Link>
            {tenant.phone && (
              <a href={`tel:${tenant.phone}`} className="cta-phone">
                Call {tenant.phone}
              </a>
            )}
            {whatsapp && (
              <a href={`https://wa.me/${whatsapp.length === 10 ? `91${whatsapp}` : whatsapp}`} className="cta-phone" target="_blank" rel="noreferrer">
                WhatsApp {first}
              </a>
            )}
          </div>
        </section>
      </main>
      <footer className="public-footer">
        <div>
          <TeacherBrand />
          <p>{tenant.tagline || tenant.subject}</p>
        </div>
        <div>
          <strong>Explore</strong>
          <a href="#about">About</a>
          <a href="#courses">Courses</a>
          {(testimonials.length > 0 || stats.length > 0) && <a href="#results">Results</a>}
        </div>
        <div>
          <strong>Contact</strong>
          {tenant.phone && <span>{tenant.phone}</span>}
          {tenant.email && <span>{tenant.email}</span>}
          {tenant.location && <span>{tenant.location}</span>}
        </div>
        <div className="powered">
          <small>Powered by</small>
          <Logo dark />
        </div>
      </footer>
    </>
  )
}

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
  role: "teacher" | "staff" | "student" | "parent"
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
 *    Students and parents are sent to their institute's own page.
 *  - institute page (/:slug/login, /:slug/signup): students and parents (teachers may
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
  const [role, setRole] = useState<"student" | "parent">("student")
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
    const learner = me.tenants.filter((t) => t.role === "student" || t.role === "parent")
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
      // ── Sign-up (students / parents on an institute page) ──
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
          role,
          displayName: name.trim(),
          batchId: role === "student" && batchId ? batchId : undefined,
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
            <Badge tone="warning">Students and parents</Badge>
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
                  : "Students and parents"}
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
            {signup && step === 1 && (
              <div className="role-tabs two-tabs">
                <button type="button" className={role === "student" ? "active" : ""} onClick={() => setRole("student")}>
                  Student
                </button>
                <button type="button" className={role === "parent" ? "active" : ""} onClick={() => setRole("parent")}>
                  Parent
                </button>
              </div>
            )}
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
                  {role === "parent" ? "Your full name (parent)" : "Full name"}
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
                {role === "student" && (tenant.courses?.length ?? 0) > 0 && (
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
                    placeholder={role === "parent" ? "e.g. My son Rohan is in Class 9" : "e.g. Class 10 CBSE, need help with algebra"}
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
                <>New student or parent? <Link to="/signup">Create an account</Link></>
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
          <p>Teachers, students and parents: sign in and we’ll take you to your teacher’s page.</p>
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
