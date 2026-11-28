/**
 * Admin → Settings → Email (owner only).
 * The institute's own SMTP account: emails to its students and staff come from
 * the institute's address, never from Classora's.
 */
import { useEffect, useState } from "react"
import { ApiError, errorMessage } from "./api"
import { useAction, useTenantCall, useTenantData } from "./portal"
import { Badge, Button, Icon, useApp } from "./ui"

interface Preset {
  key: string
  label: string
  host: string
  port: number
  secure: boolean
  help: string
}
interface Settings {
  configured: boolean
  enabled?: boolean
  host?: string
  port?: number
  secure?: boolean
  username?: string
  hasPassword?: boolean
  fromName?: string
  fromEmail?: string
  replyTo?: string | null
  lastTestAt?: string | null
  lastTestOk?: boolean | null
  lastError?: string | null
}

const presetFor = (presets: Preset[], host?: string) => presets.find((p) => p.host && p.host === host)?.key ?? (host ? "custom" : "gmail")

export function EmailSettingsPanel({ defaultTestTo, instituteName }: { defaultTestTo: string; instituteName: string }) {
  const call = useTenantCall()
  const { toast } = useApp()
  const { data, reload } = useTenantData<{ settings: Settings; presets: Preset[] }>("/admin/email-settings")
  const save = useAction()
  const test = useAction()
  const [testTo, setTestTo] = useState(defaultTestTo)
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null)
  const [f, setF] = useState({
    preset: "gmail",
    enabled: true,
    host: "smtp.gmail.com",
    port: "465",
    secure: true,
    username: "",
    password: "",
    fromName: instituteName,
    fromEmail: "",
    replyTo: "",
  })

  useEffect(() => setTestTo((t) => t || defaultTestTo), [defaultTestTo])
  useEffect(() => {
    const s = data?.settings
    if (!data || !s?.configured) return
    setF({
      preset: presetFor(data.presets, s.host),
      enabled: s.enabled ?? true,
      host: s.host ?? "",
      port: String(s.port ?? 587),
      secure: s.secure ?? false,
      username: s.username ?? "",
      password: "",
      fromName: s.fromName ?? instituteName,
      fromEmail: s.fromEmail ?? "",
      replyTo: s.replyTo ?? "",
    })
  }, [data, instituteName])

  const presets = data?.presets ?? []
  const preset = presets.find((p) => p.key === f.preset)
  const s = data?.settings
  const pickPreset = (key: string) => {
    const p = presets.find((x) => x.key === key)
    if (!p) return
    setF({ ...f, preset: key, ...(p.host ? { host: p.host, port: String(p.port), secure: p.secure } : {}) })
  }

  return (
    <section className="panel form-panel">
      <div className="panel-header">
        <div>
          <h2>Email</h2>
          <p>Your students and staff get emails from your own address: new exams, results, admissions, welcome messages.</p>
        </div>
        {s?.configured && (
          <Badge tone={!s.enabled ? "neutral" : s.lastTestOk ? "success" : s.lastTestOk === false ? "danger" : "warning"}>
            {!s.enabled ? "Turned off" : s.lastTestOk ? "Working" : s.lastTestOk === false ? "Not working" : "Not tested"}
          </Badge>
        )}
      </div>
      {!s?.configured && (
        <p className="exam-lock">
          <Icon name="Info" size={15} /> Until you set this up, your students and staff don’t get any emails. Classora never emails them for you.
        </p>
      )}
      <div className="form-grid">
        <label>
          Email provider
          <select value={f.preset} onChange={(e) => pickPreset(e.target.value)}>
            {presets.map((p) => (
              <option key={p.key} value={p.key}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Send emails as (name)
          <input maxLength={120} value={f.fromName} onChange={(e) => setF({ ...f, fromName: e.target.value })} />
        </label>
        <label>
          Your email address
          <input
            type="email"
            placeholder="office@yourinstitute.in"
            value={f.fromEmail}
            onChange={(e) => setF({ ...f, fromEmail: e.target.value, username: f.username === f.fromEmail || !f.username ? e.target.value : f.username })}
          />
        </label>
        <label>
          {f.preset === "gmail" ? "App password" : "Password"}
          <input
            type="password"
            autoComplete="new-password"
            placeholder={s?.hasPassword ? "Saved: leave empty to keep it" : f.preset === "gmail" ? "16-letter app password" : ""}
            value={f.password}
            onChange={(e) => setF({ ...f, password: e.target.value })}
          />
        </label>
      </div>
      {preset?.help && <small className="inline-note">{preset.help}</small>}
      <details className="smtp-advanced" open={f.preset === "custom"}>
        <summary>Server details</summary>
        <div className="form-grid">
          <label>
            SMTP server
            <input value={f.host} placeholder="smtp.example.com" onChange={(e) => setF({ ...f, preset: "custom", host: e.target.value.trim() })} />
          </label>
          <label>
            Port and security
            <select
              value={`${f.port}:${f.secure}`}
              onChange={(e) => {
                const [port, secure] = e.target.value.split(":")
                setF({ ...f, port, secure: secure === "true" })
              }}
            >
              <option value="465:true">465 · SSL/TLS</option>
              <option value="587:false">587 · STARTTLS</option>
              <option value="2525:false">2525 · STARTTLS</option>
              <option value="25:false">25 · STARTTLS</option>
            </select>
          </label>
          <label>
            Login (usually your email)
            <input value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} />
          </label>
          <label>
            Replies go to (optional)
            <input type="email" value={f.replyTo} onChange={(e) => setF({ ...f, replyTo: e.target.value })} />
          </label>
        </div>
      </details>
      <label className="check-line">
        <input type="checkbox" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} /> Send emails to students and staff
      </label>
      {save.error && <small className="field-error">{save.error}</small>}
      <div className="row-actions">
        <Button
          icon="Save"
          disabled={save.busy}
          onClick={() =>
            save.run(async () => {
              await call("PUT", "/admin/email-settings", {
                enabled: f.enabled,
                host: f.host,
                port: Number(f.port),
                secure: f.secure,
                username: f.username.trim() || f.fromEmail.trim(),
                ...(f.password ? { password: f.password } : {}),
                fromName: f.fromName.trim(),
                fromEmail: f.fromEmail.trim(),
                replyTo: f.replyTo.trim() || null,
              })
              setF((x) => ({ ...x, password: "" }))
              setTestResult(null)
              toast("Email settings saved. Send a test to check them.")
              await reload()
            })
          }
        >
          {save.busy ? "Saving…" : "Save"}
        </Button>
        {s?.configured && (
          <Button
            variant="ghost"
            icon="Trash2"
            onClick={() =>
              save.run(async () => {
                if (!window.confirm("Remove your email settings? Students and staff will stop getting emails.")) return
                await call("DELETE", "/admin/email-settings")
                toast("Email settings removed")
                await reload()
              })
            }
          >
            Remove
          </Button>
        )}
      </div>
      {s?.configured && (
        <div className="smtp-test">
          <label>
            Send a test email to
            <input type="email" value={testTo} onChange={(e) => setTestTo(e.target.value)} />
          </label>
          <Button
            variant="secondary"
            icon="Send"
            disabled={test.busy || !testTo}
            onClick={() =>
              test.run(async () => {
                setTestResult(null)
                try {
                  const r = await call<{ from: string }>("POST", "/admin/email-settings/test", { to: testTo.trim() })
                  setTestResult({ ok: true, text: `Sent from ${r.from}. Check the inbox (and spam folder) of ${testTo}.` })
                } catch (e) {
                  setTestResult({ ok: false, text: e instanceof ApiError ? e.message : errorMessage(e) })
                } finally {
                  await reload()
                }
              })
            }
          >
            {test.busy ? "Sending…" : "Send test"}
          </Button>
          {testResult && <p className={testResult.ok ? "field-ok" : "field-error"}>{testResult.text}</p>}
          {!testResult && s.lastTestOk === false && s.lastError && <p className="field-error">Last test failed: {s.lastError}</p>}
        </div>
      )}
    </section>
  )
}
