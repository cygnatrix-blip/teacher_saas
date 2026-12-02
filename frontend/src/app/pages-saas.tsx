import { useEffect, useState, type FormEvent } from "react"
import { Link } from "react-router"
import { Check } from "lucide-react"
import { PasswordField, passwordProblem } from "./password"
import { slugify, validateSubdomain } from "./platform-store"
import { APP_HOST, ApiError, api, auth, displayUrl, errorMessage, hasSession, siteUrl } from "./api"
import { Badge, Button, Logo, useApp } from "./ui"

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
