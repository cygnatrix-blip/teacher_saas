import {
  Suspense,
  lazy,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react"
import { Link } from "react-router"
import {
  ArrowRight,
  Check,
  ChevronRight,
  Play,
  Sparkles,
  Star,
} from "lucide-react"
import { PasswordField, passwordProblem } from "./password"
import { slugify, validateSubdomain } from "./platform-store"
import { APP_HOST, ApiError, api, auth, displayUrl, errorMessage, hasSession, siteUrl } from "./api"
import { Badge, Button, Icon, Logo, useApp } from "./ui"

// The 3D background loads on demand so it never weighs down the rest of the app.
const RadialBurst = lazy(() => import("./RadialBurst"))

const features = [
  {
    icon: "PanelsTopLeft",
    title: "Your own branded website",
    text: "Launch a professional site on your subdomain or connect your own domain—without writing code.",
  },
  {
    icon: "UsersRound",
    title: "Students, batches and attendance",
    text: "Keep every student record organised and mark daily attendance in a few taps.",
  },
  {
    icon: "WalletCards",
    title: "Fee collection made clear",
    text: "See who has paid, what is due, and send polite WhatsApp reminders instantly.",
  },
  {
    icon: "ClipboardCheck",
    title: "Tests and progress reports",
    text: "Record marks, reveal progress trends and keep parents informed throughout the term.",
  },
  {
    icon: "LibraryBig",
    title: "Notes and homework",
    text: "Share study material with the right batch and keep learning going beyond class.",
  },
  {
    icon: "MessageCircleMore",
    title: "Parent communication",
    text: "Send announcements and give parents one trusted place for fees, marks and attendance.",
  },
]

// Feature cards: round icon badge, lift-on-hover, staggered reveal on scroll.
function FeatureCards() {
  const ref = useRef<HTMLDivElement>(null)
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const node = ref.current
    if (!node || typeof IntersectionObserver === "undefined") {
      setShown(true)
      return
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setShown(true)
          observer.disconnect()
        }
      },
      { threshold: 0.15 },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  return (
    <div ref={ref} className={`fcard-grid ${shown ? "is-shown" : ""}`}>
      {features.map((feature, index) => (
        <article
          key={feature.title}
          className="fcard"
          style={{ transitionDelay: `${index * 90}ms` }}
        >
          <span className={`fcard-icon feature-tone-${index % 3}`}>
            <Icon name={feature.icon} size={24} />
          </span>
          <h3>{feature.title}</h3>
          <p>{feature.text}</p>
          <a href="#pricing">
            Learn more <ArrowRight size={13} />
          </a>
        </article>
      ))}
    </div>
  )
}

export function TeacherPlatformLanding() {
  return (
    <div className="saas-site">
      <header className="saas-nav">
        <Logo dark to="/" />
        <nav>
          <a href="#product">Product</a>
          <a href="#features">Features</a>
          <a href="#pricing">Pricing</a>
          <a href="#stories">Customers</a>
        </nav>
        <div>
          <Link to="/platform/login" className="saas-login">
            Sign in
          </Link>
          <Link to="/teacher-signup" className="btn btn-primary">
            Start free <ArrowRight size={15} />
          </Link>
        </div>
      </header>

      <main>
        <section className="saas-hero">
          <Suspense fallback={null}>
            <RadialBurst />
          </Suspense>
          <div className="saas-hero-inner">
            <div className="saas-hero-copy">
              <Badge tone="brand">
                <Sparkles size={13} /> Built for India’s independent teachers
              </Badge>
              <h1>
                Your classes deserve
                <br />a <em>smarter home.</em>
              </h1>
              <p>
                Build your branded website, manage students, collect fees and
                keep parents informed—from one simple workspace.
              </p>
              <div className="saas-hero-actions">
                <Link
                  to="/teacher-signup"
                  className="btn btn-primary btn-large"
                >
                  Create your teacher site <ArrowRight size={17} />
                </Link>
                <a href="#product" className="btn btn-secondary btn-large">
                  <Play size={14} fill="currentColor" /> See how it works
                </a>
              </div>
              <div className="saas-proof">
                <span className="avatar-stack">
                  <i>RS</i>
                  <i>SB</i>
                  <i>AV</i>
                </span>
                <span>
                  <strong>
                    4.9 <Star size={12} fill="#f9b900" color="#f9b900" />
                  </strong>
                  <small>Trusted by 500+ teachers</small>
                </span>
              </div>
            </div>

            <div
              className="saas-product-stage"
              aria-label="Classora dashboard preview"
            >
              <div className="saas-dashboard-preview">
                <aside>
                  <Logo />
                  {[
                    ["LayoutDashboard", "Overview"],
                    ["Users", "Students"],
                    ["Layers3", "Batches"],
                    ["CalendarCheck", "Attendance"],
                    ["IndianRupee", "Fees"],
                  ].map(([icon, label], index) => (
                    <span className={index === 0 ? "active" : ""} key={label}>
                      <Icon name={icon} size={13} />
                      {label}
                    </span>
                  ))}
                </aside>
                <section>
                  <div className="preview-topbar">
                    <span>
                      <small>WEDNESDAY, 15 JANUARY</small>
                      <strong>Good morning, Rahul.</strong>
                    </span>
                    <i>RS</i>
                  </div>
                  <div className="preview-stats">
                    <div>
                      <span>
                        <Icon name="Users" size={14} />
                      </span>
                      <small>ACTIVE STUDENTS</small>
                      <strong>124</strong>
                      <em>+8 this month</em>
                    </div>
                    <div>
                      <span>
                        <Icon name="WalletCards" size={14} />
                      </span>
                      <small>JANUARY INCOME</small>
                      <strong>₹96,400</strong>
                      <em>+11.2%</em>
                    </div>
                    <div>
                      <span>
                        <Icon name="CalendarCheck" size={14} />
                      </span>
                      <small>ATTENDANCE</small>
                      <strong>89%</strong>
                      <em>68 present</em>
                    </div>
                  </div>
                  <div className="preview-content">
                    <div className="preview-chart">
                      <span>
                        <strong>Monthly collections</strong>
                        <small>Last six months</small>
                      </span>
                      <svg
                        viewBox="0 0 360 125"
                        role="img"
                        aria-label="Rising income chart"
                      >
                        <defs>
                          <linearGradient
                            id="saasChart"
                            x1="0"
                            y1="0"
                            x2="0"
                            y2="1"
                          >
                            <stop
                              offset="0"
                              stopColor="#533afd"
                              stopOpacity=".28"
                            />
                            <stop
                              offset="1"
                              stopColor="#533afd"
                              stopOpacity="0"
                            />
                          </linearGradient>
                        </defs>
                        <path
                          d="M0 104 C42 96 52 70 90 77 S145 92 180 62 S244 54 270 35 S320 44 360 12 L360 125 L0 125Z"
                          fill="url(#saasChart)"
                        />
                        <path
                          d="M0 104 C42 96 52 70 90 77 S145 92 180 62 S244 54 270 35 S320 44 360 12"
                          fill="none"
                          stroke="#533afd"
                          strokeWidth="3"
                        />
                      </svg>
                    </div>
                    <div className="preview-classes">
                      <strong>Today’s classes</strong>
                      {[
                        ["4:30", "Class 9 · Science"],
                        ["6:00", "Class 10 · Maths"],
                        ["7:30", "JEE Foundation"],
                      ].map(([time, label]) => (
                        <span key={time}>
                          <i>{time}</i>
                          <b>{label}</b>
                          <ChevronRight size={12} />
                        </span>
                      ))}
                    </div>
                  </div>
                </section>
              </div>
              <div className="saas-float saas-fee-float">
                <span>
                  <Check size={13} />
                </span>
                <div>
                  <strong>Fee received</strong>
                  <small>₹1,800 from Aarav</small>
                </div>
              </div>
              <div className="saas-float saas-site-float">
                <Icon name="Globe2" size={18} />
                <div>
                  <small>YOUR WEBSITE IS LIVE</small>
                  <strong>{APP_HOST}/rahulsir</strong>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className="saas-metrics">
          <span>
            Made for tuition teachers, coaching centres and independent
            educators
          </span>
          <div>
            <p>
              <strong>500+</strong>
              <small>Teacher workspaces</small>
            </p>
            <p>
              <strong>48K+</strong>
              <small>Students managed</small>
            </p>
            <p>
              <strong>₹2.4Cr</strong>
              <small>Fees tracked</small>
            </p>
            <p>
              <strong>99.9%</strong>
              <small>Platform uptime</small>
            </p>
          </div>
        </section>

        <section className="saas-product-section" id="product">
          <div className="saas-section-heading">
            <span className="eyebrow">One connected workspace</span>
            <h2>
              Less administration.
              <br />
              More time to teach.
            </h2>
            <p>
              Replace spreadsheets, scattered WhatsApp messages and paper
              registers with a system that stays organised for you.
            </p>
          </div>
          <div className="saas-workflow">
            <div className="workflow-copy">
              <Badge tone="brand">01 · Your digital presence</Badge>
              <h3>A professional website that feels like you.</h3>
              <p>
                Add your logo, brand colour, courses, fees and contact details.
                Publish instantly on your Classora subdomain or connect a custom
                domain.
              </p>
              <ul>
                <li>
                  <Check size={14} /> No coding or designer required
                </li>
                <li>
                  <Check size={14} /> Works beautifully on every phone
                </li>
                <li>
                  <Check size={14} /> Student join requests built in
                </li>
              </ul>
              <Link to="/teacher-signup">
                Build your site <ArrowRight size={15} />
              </Link>
            </div>
            <div className="website-builder-preview">
              <div className="builder-controls">
                <span>
                  <Icon name="Palette" /> Branding
                </span>
                <label>
                  Logo <i>RS</i>
                </label>
                <label>
                  Brand colour <i className="colour-dot" />
                </label>
                <label>
                  Display name <b>Rahul Sir’s Studio</b>
                </label>
              </div>
              <div className="builder-site">
                <div>
                  <i />
                  <i />
                  <i />
                  <span>{APP_HOST}/rahulsir</span>
                </div>
                <section>
                  <b>RS</b>
                  <nav>About &nbsp; Courses &nbsp; Contact</nav>
                  <h4>
                    Build strong concepts.
                    <br />
                    <em>Score with confidence.</em>
                  </h4>
                  <p>Personalised coaching for Classes 9–10.</p>
                  <button>Join a batch →</button>
                </section>
              </div>
            </div>
          </div>
        </section>

        <section
          className="saas-features-section saas-features-light"
          id="features"
        >
          <div className="saas-section-heading centered">
            <span className="eyebrow">Everything you need</span>
            <h2>Simple tools. Serious impact.</h2>
            <p>
              Each feature is designed around the way Indian teachers actually
              run their classes.
            </p>
          </div>
          <FeatureCards />
        </section>

        <section className="saas-story-section" id="stories">
          <div className="saas-story-card">
            <div>
              <span className="story-quote">“</span>
              <blockquote>
                Classora gave my coaching centre the professional identity I
                always wanted. Parents get every update, and I finally know
                exactly which fees are pending.
              </blockquote>
              <span className="story-person">
                <i>RS</i>
                <span>
                  <strong>Rahul Sharma</strong>
                  <small>Mathematics teacher · Kolkata</small>
                </span>
              </span>
            </div>
            <aside>
              <span>
                <strong>6 hrs</strong>
                <small>saved every week</small>
              </span>
              <span>
                <strong>96%</strong>
                <small>on-time fee collection</small>
              </span>
              <span>
                <strong>124</strong>
                <small>active students</small>
              </span>
            </aside>
          </div>
        </section>

        <section className="saas-pricing-section" id="pricing">
          <div className="saas-section-heading">
            <span className="eyebrow">Clear, simple pricing</span>
            <h2>Start small. Grow on your terms.</h2>
            <p>No setup fees. Cancel any time. All prices exclude GST.</p>
          </div>
          <div className="saas-pricing-grid">
            <article>
              <Badge>STARTER</Badge>
              <h3>
                ₹399 <small>/ month</small>
              </h3>
              <p>For independent tutors starting their digital journey.</p>
              <ul>
                {[
                  "Up to 75 active students",
                  "Branded teacher website",
                  "Attendance and fees",
                  "Tests and materials",
                ].map((item) => (
                  <li key={item}>
                    <Check size={14} /> {item}
                  </li>
                ))}
              </ul>
              <Link to="/teacher-signup" className="btn btn-secondary">
                Start free
              </Link>
            </article>
            <article className="recommended">
              <Badge tone="brand">MOST POPULAR</Badge>
              <h3>
                ₹999 <small>/ month</small>
              </h3>
              <p>For established teachers and growing coaching businesses.</p>
              <ul>
                {[
                  "Up to 300 active students",
                  "Custom domain and branding",
                  "WhatsApp fee reminders",
                  "Parent progress reports",
                ].map((item) => (
                  <li key={item}>
                    <Check size={14} /> {item}
                  </li>
                ))}
              </ul>
              <Link to="/teacher-signup" className="btn btn-primary">
                Start 14-day trial
              </Link>
            </article>
            <article>
              <Badge>INSTITUTE</Badge>
              <h3>
                ₹2,499 <small>/ month</small>
              </h3>
              <p>For institutes with multiple teachers and larger teams.</p>
              <ul>
                {[
                  "Unlimited students",
                  "Multiple staff accounts",
                  "Advanced reports",
                  "Priority onboarding",
                ].map((item) => (
                  <li key={item}>
                    <Check size={14} /> {item}
                  </li>
                ))}
              </ul>
              <Link to="/teacher-signup" className="btn btn-secondary">
                Talk to us
              </Link>
            </article>
          </div>
        </section>

        <section className="saas-final-cta">
          <div>
            <span className="eyebrow light">Your next chapter</span>
            <h2>
              Ready to build a coaching
              <br />
              brand students trust?
            </h2>
            <p>Launch your teacher workspace in less than five minutes.</p>
          </div>
          <div>
            <Link to="/teacher-signup" className="btn btn-light btn-large">
              Create your free account <ArrowRight size={17} />
            </Link>
            <small>No credit card required</small>
          </div>
        </section>
      </main>

      <footer className="saas-footer">
        <div>
          <Logo dark to="/" />
          <p>Helping India’s teachers teach, manage and grow.</p>
        </div>
        <div>
          <strong>Product</strong>
          <a href="#features">Features</a>
          <a href="#pricing">Pricing</a>
          <Link to="/platform/login">Sign in</Link>
        </div>
        <div>
          <strong>For teachers</strong>
          <Link to="/teacher-signup">Create account</Link>
          <a href="#stories">Customer stories</a>
          <a href="#product">Website builder</a>
        </div>
        <div>
          <strong>Support</strong>
          <span>help@classora.in</span>
          <span>Made in India</span>
        </div>
      </footer>
    </div>
  )
}

type SlugCheck =
  | { state: "idle" | "checking" }
  | { state: "ok"; url: string }
  | { state: "bad"; reason: string; suggestions: string[] }

interface Application {
  id: string
  name: string
  slug: string
  status: "pending" | "active" | "rejected" | "suspended" | "archived"
  rejectionReason: string | null
  url: string | null
  reservedUrl: string
}

const toE164 = (phone: string) => `+91${phone.replace(/\D/g, "").slice(-10)}`

/**
 * Teacher registration → real backend:
 *  1. details (+ live slug availability)   2. email code (POST /auth/email-otp/request|verify)
 *  3. set password (POST /auth/password)   4. POST /teacher-signup → status "pending"
 * The platform admin then approves it in /platform/approvals.
 */
export function TeacherSignupPage() {
  const [step, setStep] = useState<1 | 2 | 3>(1)
  const [form, setForm] = useState({
    name: "",
    brand: "",
    kind: "individual",
    subject: "",
    email: "",
    phone: "",
    subdomain: "",
    password: "",
    confirm: "",
  })
  const [otp, setOtp] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [slugCheck, setSlugCheck] = useState<SlugCheck>({ state: "idle" })
  const [verifiedEmail, setVerifiedEmail] = useState<string | null>(null)
  const [resendIn, setResendIn] = useState(0)
  const [application, setApplication] = useState<Application | null>(null)
  const [note, setNote] = useState("")
  const { toast } = useApp()
  const set = (key: keyof typeof form, value: string) =>
    setForm((current) => ({ ...current, [key]: value }))

  // Live availability check (debounced). The server is the source of truth.
  useEffect(() => {
    const slug = form.subdomain
    if (slug.length < 3) {
      setSlugCheck({ state: "idle" })
      return
    }
    setSlugCheck({ state: "checking" })
    const timer = window.setTimeout(async () => {
      try {
        const r = await api<{ available: boolean; reason: string | null; url?: string; suggestions: string[] }>(
          "GET",
          `/teacher-signup/slug-available?slug=${encodeURIComponent(slug)}`,
        )
        setSlugCheck(
          r.available
            ? { state: "ok", url: r.url ?? `${APP_HOST}/${slug}` }
            : { state: "bad", reason: r.reason ?? "Not available", suggestions: r.suggestions },
        )
      } catch {
        setSlugCheck({ state: "idle" }) // offline: let the server decide on submit
      }
    }, 400)
    return () => window.clearTimeout(timer)
  }, [form.subdomain])

  useEffect(() => {
    if (resendIn <= 0) return
    const t = window.setTimeout(() => setResendIn((s) => s - 1), 1000)
    return () => window.clearTimeout(t)
  }, [resendIn])

  const submitApplication = async () => {
    try {
      const r = await api<{ application: Application }>("POST", "/teacher-signup", {
        instituteName: form.brand,
        kind: form.kind,
        slug: form.subdomain,
        subject: form.subject || undefined,
        contactEmail: form.email.trim().toLowerCase(),
        contactPhone: toE164(form.phone),
      })
      setApplication(r.application)
      setStep(3)
      toast("Request sent for approval")
    } catch (e) {
      if (e instanceof ApiError && e.code === "SLUG_TAKEN") {
        const suggestions = ((e.details as { suggestions?: string[] } | undefined)?.suggestions) ?? []
        setSlugCheck({ state: "bad", reason: "Already taken", suggestions })
        setStep(1)
        setError("That website link was just taken. Pick another one.")
        return
      }
      if (e instanceof ApiError && e.code === "APPLICATION_EXISTS") {
        // Already applied with this email: show the existing application.
        const mine = await api<{ items: Application[] }>("GET", "/teacher-signup/applications")
        setApplication(mine.items[0] ?? null)
        setNote("You already have an application with this email address.")
        setStep(3)
        return
      }
      throw e
    }
  }

  const email = form.email.trim().toLowerCase()
  const sendOtp = async () => {
    await auth.requestEmailOtp(email)
    setResendIn(30)
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setError("")
    setBusy(true)
    try {
      if (step === 1) {
        const problem =
          (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? null : "Enter a valid email address.") ||
          (/^[6-9]\d{9}$/.test(form.phone.replace(/\D/g, "").slice(-10)) ? null : "Enter a valid 10-digit contact number.") ||
          validateSubdomain(form.subdomain) ||
          (slugCheck.state === "bad" ? slugCheck.reason : null) ||
          passwordProblem(form.password, form.confirm)
        if (problem) return setError(problem)
        // Email already verified in this session (e.g. came back to change the link).
        if (hasSession() && verifiedEmail === email) return await submitApplication()
        await sendOtp()
        setStep(2)
        return
      }
      // Step 2: verify OTP → set password → apply
      await auth.verifyEmailOtp(email, otp, form.name)
      setVerifiedEmail(email)
      try {
        await auth.setPassword(form.password)
      } catch (e) {
        // Existing account that already has a password: keep it.
        if (!(e instanceof ApiError && e.code === "CURRENT_PASSWORD_INVALID")) throw e
        setNote("This email already had a Classora password, so we kept your existing one.")
      }
      await submitApplication()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const checkStatus = async () => {
    setBusy(true)
    try {
      const mine = await api<{ items: Application[] }>("GET", "/teacher-signup/applications")
      const latest = mine.items.find((a) => a.id === application?.id) ?? mine.items[0]
      if (latest) setApplication(latest)
    } catch (e) {
      toast(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  // Local dev → http://localhost:8443/<slug>; production → classora.cygnatrix.com/<slug>
  const reservedUrl = siteUrl(application?.slug ?? form.subdomain)

  return (
    <div className="teacher-signup-shell">
      <header>
        <Logo dark to="/" />
        <span>
          Already have an account? <Link to="/login">Sign in</Link>
        </span>
      </header>
      <main>
        <section className="teacher-signup-copy">
          <Badge tone="brand">14-day free trial</Badge>
          <h1>
            Your teaching business,
            <br />
            beautifully organised.
          </h1>
          <p>
            Join hundreds of teachers using Classora to manage students,
            payments and their online presence.
          </p>
          <div>
            {[
              "Your own branded teacher website",
              "Student, fee and attendance management",
              "Approved by our team within one working day",
            ].map((item) => (
              <span key={item}>
                <Check size={15} /> {item}
              </span>
            ))}
          </div>
        </section>
        <section className="teacher-register-card">
          {step === 3 ? (
            <div className="signup-done">
              <span className={`stat-icon ${application?.status === "rejected" ? "stat-warning" : "stat-success"}`}>
                <Check size={22} />
              </span>
              {application?.status === "active" ? (
                <>
                  <h2>You’re approved 🎉</h2>
                  <p>Your website is live at:</p>
                  <a className="reserved-domain" href={reservedUrl}>
                    {displayUrl(reservedUrl)}
                  </a>
                </>
              ) : application?.status === "rejected" ? (
                <>
                  <h2>Application needs changes</h2>
                  <p>{application.rejectionReason ?? "Our team couldn’t approve this application yet."}</p>
                  <p>Contact support to update your details and resubmit.</p>
                </>
              ) : (
                <>
                  <h2>Request received</h2>
                  <p>
                    Thanks, {form.name.split(" ")[0] || "teacher"}. Our team is
                    reviewing your application. Once approved, your website will go
                    live at:
                  </p>
                  <strong className="reserved-domain">{displayUrl(reservedUrl)}</strong>
                  <p>Sign in with your email and password to check the status any time. We’ll also email you when it’s approved.</p>
                </>
              )}
              {note && <small className="demo-hint">{note}</small>}
              {application?.status !== "active" && (
                <Button variant="secondary" className="full-button" icon="RefreshCw" onClick={checkStatus} disabled={busy}>
                  {busy ? "Checking…" : "Check approval status"}
                </Button>
              )}
              <Link to="/" className="btn btn-secondary full-button">
                Back to home
              </Link>
            </div>
          ) : (
            <>
              <div className="signup-steps">
                <span className="active">1</span>
                <i className={step === 2 ? "complete" : ""} />
                <span className={step === 2 ? "active" : ""}>2</span>
              </div>
              <span className="eyebrow">
                {step === 1 ? "Create your teacher account" : "Verify your email"}
              </span>
              <h2>{step === 1 ? "Tell us about your classes" : "Enter the 6-digit code"}</h2>
              <p>
                {step === 1
                  ? "We’ll use these details to prepare your new workspace."
                  : `We emailed a 6-digit code to ${email}. Check your inbox and spam folder. It expires in 10 minutes.`}
              </p>
              <form onSubmit={submit}>
                {step === 1 ? (
                  <>
                    <label>
                      Your full name
                      <input
                        required
                        placeholder="e.g. Rahul Sharma"
                        value={form.name}
                        onChange={(event) => set("name", event.target.value)}
                      />
                    </label>
                    <fieldset className="check-group">
                      <legend>You are</legend>
                      <label className="check-line">
                        <input type="radio" name="kind" checked={form.kind === "individual"} onChange={() => set("kind", "individual")} /> An individual teacher
                      </label>
                      <label className="check-line">
                        <input type="radio" name="kind" checked={form.kind === "coaching_center"} onChange={() => set("kind", "coaching_center")} /> A coaching centre with several teachers
                      </label>
                    </fieldset>
                    <label>
                      Coaching or brand name
                      <input
                        required
                        placeholder="e.g. Rahul Sir’s Learning Studio"
                        value={form.brand}
                        onChange={(event) => {
                          set("brand", event.target.value)
                          if (!form.subdomain || form.subdomain === slugify(form.brand))
                            set("subdomain", slugify(event.target.value))
                        }}
                      />
                    </label>
                    <label>
                      Your website link
                      <div className="subdomain-input">
                        <span className="url-prefix">{APP_HOST}/</span>
                        <input
                          required
                          value={form.subdomain}
                          onChange={(event) => set("subdomain", slugify(event.target.value))}
                        />
                      </div>
                      {slugCheck.state === "checking" && <small className="demo-hint">Checking…</small>}
                      {slugCheck.state === "ok" && <small className="field-ok">Available</small>}
                      {slugCheck.state === "bad" && (
                        <small className="field-error">
                          {slugCheck.reason}
                          {slugCheck.suggestions.length > 0 && " · Try: "}
                          {slugCheck.suggestions.map((s, i) => (
                            <button
                              key={s}
                              type="button"
                              className="link-button"
                              onClick={() => set("subdomain", s)}
                            >
                              {i ? ", " : ""}
                              {s}
                            </button>
                          ))}
                        </small>
                      )}
                    </label>
                    <label>
                      What do you teach?
                      <input
                        required
                        placeholder="e.g. Mathematics, Classes 9–10"
                        value={form.subject}
                        onChange={(event) => set("subject", event.target.value)}
                      />
                    </label>
                    <label>
                      Email address
                      <input
                        required
                        type="email"
                        autoComplete="email"
                        placeholder="rahul@example.com"
                        value={form.email}
                        onChange={(event) => set("email", event.target.value)}
                      />
                    </label>
                    <label>
                      Contact number (shown to students)
                      <div className="phone-input">
                        <span>+91</span>
                        <input
                          required
                          inputMode="numeric"
                          autoComplete="tel-national"
                          placeholder="98310 24816"
                          value={form.phone}
                          onChange={(event) => set("phone", event.target.value.replace(/[^\d ]/g, ""))}
                        />
                      </div>
                    </label>
                    <PasswordField
                      label="Password"
                      value={form.password}
                      onChange={(value) => set("password", value)}
                      placeholder="At least 8 characters"
                      autoComplete="new-password"
                    />
                    <PasswordField
                      label="Confirm password"
                      value={form.confirm}
                      onChange={(value) => set("confirm", value)}
                      placeholder="Re-enter your password"
                      autoComplete="new-password"
                    />
                  </>
                ) : (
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
                        onChange={(event) => setOtp(event.target.value.replace(/\D/g, ""))}
                      />
                    </label>
                    <small className="demo-hint">
                      Wrong email?{" "}
                      <button type="button" className="link-button" onClick={() => setStep(1)}>
                        Edit details
                      </button>
                      {" · "}
                      <button
                        type="button"
                        className="link-button"
                        disabled={resendIn > 0 || busy}
                        onClick={async () => {
                          try {
                            await sendOtp()
                            toast("New code sent to your email")
                          } catch (e) {
                            setError(errorMessage(e))
                          }
                        }}
                      >
                        {resendIn > 0 ? `Resend in ${resendIn}s` : "Resend code"}
                      </button>
                    </small>
                  </>
                )}
                {error && <small className="field-error">{error}</small>}
                <Button type="submit" className="full-button" icon="ArrowRight" disabled={busy}>
                  {busy ? "Please wait…" : step === 1 ? "Email me a verification code" : "Verify & submit for approval"}
                </Button>
              </form>
              <small>
                By creating an account, you agree to the Terms of Service and
                Privacy Policy.
              </small>
            </>
          )}
        </section>
      </main>
    </div>
  )
}
