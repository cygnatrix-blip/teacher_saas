/**
 * Owner settings: Storage (Google Drive) and Payments (own gateway / UPI).
 */
import { useEffect, useState } from "react"
import QRCode from "qrcode"
import { errorMessage } from "./api"
import { useAction, useTenantCall, useTenantData } from "./portal"
import { Badge, Button, Icon, useApp } from "./ui"

const fmtBytes = (b: number | null) => (b == null ? "—" : b >= 1073741824 ? `${(b / 1073741824).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1048576))} MB`)

// ═════════════════════════════════════════════════════════════════════════
// Storage
// ═════════════════════════════════════════════════════════════════════════
interface DriveStatus {
  available: boolean
  accounts: { id: string; email: string; status: "active" | "reconnect"; lastError: string | null; quotaLimitBytes: number | null; quotaUsedBytes: number | null }[]
  files: { total: number; inDrive: number; pending: number; failed: number; onlyInDrive: number }
  serverCopy: { keep: boolean }
}

export function StoragePanel() {
  const call = useTenantCall()
  const { toast } = useApp()
  const { data, error, reload } = useTenantData<DriveStatus>("/admin/integrations/google-drive")
  const action = useAction()
  const result = new URLSearchParams(window.location.search)
  const drive = result.get("drive")

  useEffect(() => {
    if (drive === "connected") toast("Google Drive connected")
  }, [drive, toast])

  const connect = () =>
    action.run(async () => {
      const r = await call<{ url: string }>("POST", "/admin/integrations/google-drive/connect")
      window.location.href = r.url // Google sign-in; comes back to this page
    })

  return (
    <section className="panel form-panel">
      <div className="panel-header">
        <div>
          <h2>File storage</h2>
          <p>Study material and documents are kept safely on Classora’s server. You can also keep a copy in your own Google Drive.</p>
        </div>
        {data?.accounts.some((a) => a.status === "active") && <Badge tone="success">Google Drive connected</Badge>}
      </div>
      {drive === "error" && <p className="field-error">Google Drive could not be connected: {result.get("reason") ?? "please try again"}.</p>}
      {drive === "cancelled" && <p className="inline-note">Connecting Google Drive was cancelled.</p>}
      {error && <p className="field-error">{error}</p>}
      {data && !data.available && (
        <p className="exam-lock">
          <Icon name="Info" size={15} /> Google Drive isn’t switched on for Classora yet. Your files are still stored safely on our server.
        </p>
      )}
      {data?.available && (
        <>
          {data.accounts.length === 0 ? (
            <div className="empty-inline">
              <p>
                Connect a Google account and Classora copies your files into a <strong>Classora – (your institute)</strong> folder in its
                Drive, within about 5 minutes. Classora can only see the files it puts there, nothing else in your Drive.
              </p>
              <p className="inline-note">Tip: create a separate Gmail account for your institute’s files, e.g. yourinstitute.files@gmail.com.</p>
            </div>
          ) : (
            <div className="drive-accounts">
              {data.accounts.map((a) => {
                const pct = a.quotaLimitBytes && a.quotaUsedBytes != null ? Math.min(100, Math.round((a.quotaUsedBytes / a.quotaLimitBytes) * 100)) : null
                return (
                  <div key={a.id} className="drive-account">
                    <Icon name="Cloud" />
                    <div>
                      <strong>{a.email}</strong>
                      {a.status === "reconnect" ? (
                        <small className="text-danger">Google access was removed. Press “Connect again”.</small>
                      ) : (
                        <small>
                          {fmtBytes(a.quotaUsedBytes)} used of {a.quotaLimitBytes ? fmtBytes(a.quotaLimitBytes) : "unlimited"}
                        </small>
                      )}
                      {pct != null && (
                        <span className="bar" aria-label={`${pct}% full`}>
                          <i style={{ width: `${pct}%` }} className={pct > 90 ? "low" : ""} />
                        </span>
                      )}
                    </div>
                    <span className="row-actions">
                      {a.status === "reconnect" && (
                        <Button variant="secondary" disabled={action.busy} onClick={connect}>
                          Connect again
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        disabled={action.busy}
                        onClick={() =>
                          action.run(async () => {
                            if (!window.confirm(`Disconnect ${a.email}? Files already in that Drive stay there.`)) return
                            await call("POST", `/admin/integrations/google-drive/accounts/${a.id}/disconnect`)
                            toast("Disconnected")
                            await reload()
                          })
                        }
                      >
                        Disconnect
                      </Button>
                    </span>
                  </div>
                )
              })}
            </div>
          )}
          {action.error && <small className="field-error">{action.error}</small>}
          <div className="row-actions">
            <Button icon="Cloud" disabled={action.busy} onClick={connect}>
              {data.accounts.length ? "Connect another Google account" : "Connect Google Drive"}
            </Button>
          </div>
          <small className="inline-note">
            Google may show an “unverified app” screen the first time. If so, press <strong>Advanced → Go to Classora</strong>. When a Drive
            gets full, connect another account and new files go there.
          </small>
        </>
      )}
      {data && (
        <dl className="domain-facts">
          <div>
            <dt>Files</dt>
            <dd>{data.files.total}</dd>
          </div>
          <div>
            <dt>Copied to Drive</dt>
            <dd>{data.files.inDrive}</dd>
          </div>
          <div>
            <dt>Waiting</dt>
            <dd>{data.files.pending}</dd>
          </div>
          {data.files.failed > 0 && (
            <div>
              <dt>Could not copy</dt>
              <dd className="text-danger">{data.files.failed}</dd>
            </div>
          )}
          <div>
            <dt>Copy on Classora’s server</dt>
            <dd>{data.serverCopy.keep ? "Kept" : "Removed (agreed with Classora)"}</dd>
          </div>
        </dl>
      )}
    </section>
  )
}

// ═════════════════════════════════════════════════════════════════════════
// Payments
// ═════════════════════════════════════════════════════════════════════════
interface PaymentSettings {
  provider: "none" | "razorpay" | "cashfree" | "mock"
  razorpayKeyId: string | null
  hasRazorpayKeySecret: boolean
  hasRazorpayWebhookSecret: boolean
  cashfreeAppId: string | null
  hasCashfreeSecret: boolean
  cashfreeSandbox: boolean
  upiEnabled: boolean
  upiId: string | null
  upiName: string | null
  upiNote: string | null
  onlineReady: boolean
  webhooks: { razorpay: string; cashfree: string }
  allowTestMode: boolean
}

export const upiLink = (o: { id: string; name: string; amountPaise?: number; note?: string }) => {
  const q = new URLSearchParams({ pa: o.id, pn: o.name, cu: "INR", ...(o.amountPaise ? { am: (o.amountPaise / 100).toFixed(2) } : {}), ...(o.note ? { tn: o.note.slice(0, 40) } : {}) })
  return `upi://pay?${q.toString().replace(/\+/g, "%20")}`
}

export function UpiQr({ link, size = 180 }: { link: string; size?: number }) {
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    void QRCode.toDataURL(link, { width: size, margin: 1, errorCorrectionLevel: "M" }).then((d) => alive && setSrc(d))
    return () => {
      alive = false
    }
  }, [link, size])
  return src ? <img src={src} width={size} height={size} alt="UPI QR code" className="upi-qr" /> : <span className="upi-qr" style={{ width: size, height: size }} />
}

function Copyable({ value }: { value: string }) {
  const { toast } = useApp()
  return (
    <span className="copy-field">
      <code>{value}</code>
      <button type="button" className="icon-button" aria-label="Copy" onClick={() => void navigator.clipboard.writeText(value).then(() => toast("Copied"))}>
        <Icon name="Copy" size={14} />
      </button>
    </span>
  )
}

export function PaymentsPanel({ instituteName }: { instituteName: string }) {
  const call = useTenantCall()
  const { toast } = useApp()
  const { data, reload } = useTenantData<{ settings: PaymentSettings }>("/admin/payment-settings")
  const save = useAction()
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null)
  const [f, setF] = useState({
    provider: "none" as PaymentSettings["provider"],
    razorpayKeyId: "",
    razorpayKeySecret: "",
    razorpayWebhookSecret: "",
    cashfreeAppId: "",
    cashfreeSecret: "",
    cashfreeSandbox: false,
    upiEnabled: false,
    upiId: "",
    upiName: "",
    upiNote: "",
  })
  const s = data?.settings
  useEffect(() => {
    if (!s) return
    setF((x) => ({
      ...x,
      provider: s.provider,
      razorpayKeyId: s.razorpayKeyId ?? "",
      cashfreeAppId: s.cashfreeAppId ?? "",
      cashfreeSandbox: s.cashfreeSandbox,
      upiEnabled: s.upiEnabled,
      upiId: s.upiId ?? "",
      upiName: s.upiName ?? instituteName,
      upiNote: s.upiNote ?? "",
      razorpayKeySecret: "",
      razorpayWebhookSecret: "",
      cashfreeSecret: "",
    }))
  }, [s, instituteName])
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }))
  const upiPreview = f.upiId && /@/.test(f.upiId) ? upiLink({ id: f.upiId.trim(), name: f.upiName.trim() || instituteName, amountPaise: 100000, note: "Fee" }) : null

  return (
    <section className="panel form-panel">
      <div className="panel-header">
        <div>
          <h2>Payments</h2>
          <p>Students pay straight into your account. Classora never holds your money.</p>
        </div>
        {s && <Badge tone={s.onlineReady || s.upiEnabled ? "success" : "warning"}>{s.onlineReady ? "Online payments on" : s.upiEnabled ? "UPI on" : "Cash only"}</Badge>}
      </div>

      <fieldset className="check-group">
        <legend>Online payment (card, net banking, UPI) through your own gateway</legend>
        {(["none", "razorpay", "cashfree", ...(s?.allowTestMode ? (["mock"] as const) : [])] as const).map((p) => (
          <label className="check-line" key={p}>
            <input type="radio" name="provider" checked={f.provider === p} onChange={() => set("provider", p)} />
            {p === "none" ? "No gateway" : p === "razorpay" ? "Razorpay" : p === "cashfree" ? "Cashfree" : "Test mode (development only)"}
          </label>
        ))}
      </fieldset>

      {f.provider === "razorpay" && (
        <div className="gateway-box">
          <p className="inline-note">
            In Razorpay: <strong>Account &amp; Settings → API Keys</strong> for the Key ID and Secret. Then <strong>Webhooks → Add new</strong> with
            this URL, event <strong>payment.captured</strong>, and a secret you choose:
          </p>
          {s && <Copyable value={s.webhooks.razorpay} />}
          <div className="form-grid">
            <label>
              Key ID
              <input placeholder="rzp_live_…" value={f.razorpayKeyId} onChange={(e) => set("razorpayKeyId", e.target.value.trim())} />
            </label>
            <label>
              Key Secret
              <input type="password" autoComplete="new-password" placeholder={s?.hasRazorpayKeySecret ? "Saved: leave empty to keep" : ""} value={f.razorpayKeySecret} onChange={(e) => set("razorpayKeySecret", e.target.value)} />
            </label>
            <label>
              Webhook secret
              <input type="password" autoComplete="new-password" placeholder={s?.hasRazorpayWebhookSecret ? "Saved: leave empty to keep" : "The one you typed in Razorpay"} value={f.razorpayWebhookSecret} onChange={(e) => set("razorpayWebhookSecret", e.target.value)} />
            </label>
          </div>
        </div>
      )}
      {f.provider === "cashfree" && (
        <div className="gateway-box">
          <p className="inline-note">
            In Cashfree: <strong>Developers → API Keys</strong> for the App ID and Secret Key. Then <strong>Developers → Webhooks</strong>, add
            this URL for <strong>Payment Success</strong>:
          </p>
          {s && <Copyable value={s.webhooks.cashfree} />}
          <div className="form-grid">
            <label>
              App ID
              <input value={f.cashfreeAppId} onChange={(e) => set("cashfreeAppId", e.target.value.trim())} />
            </label>
            <label>
              Secret Key
              <input type="password" autoComplete="new-password" placeholder={s?.hasCashfreeSecret ? "Saved: leave empty to keep" : ""} value={f.cashfreeSecret} onChange={(e) => set("cashfreeSecret", e.target.value)} />
            </label>
          </div>
          <label className="check-line">
            <input type="checkbox" checked={f.cashfreeSandbox} onChange={(e) => set("cashfreeSandbox", e.target.checked)} /> These are Test (sandbox) keys
          </label>
        </div>
      )}

      <fieldset className="check-group">
        <legend>UPI to your own account (no gateway, no fees)</legend>
        <label className="check-line">
          <input type="checkbox" checked={f.upiEnabled} onChange={(e) => set("upiEnabled", e.target.checked)} /> Let students pay by UPI and send me the
          transaction ID to confirm
        </label>
        {f.upiEnabled && (
          <div className="upi-setup">
            <div className="form-grid">
              <label>
                UPI ID
                <input placeholder="yourname@okaxis" value={f.upiId} onChange={(e) => set("upiId", e.target.value.trim())} />
              </label>
              <label>
                Name shown to students
                <input value={f.upiName} onChange={(e) => set("upiName", e.target.value)} />
              </label>
              <label className="span-2">
                Note for students (optional)
                <input placeholder="e.g. Write your roll number in the payment note" value={f.upiNote} onChange={(e) => set("upiNote", e.target.value)} />
              </label>
            </div>
            {upiPreview && (
              <figure className="upi-preview">
                <UpiQr link={upiPreview} size={140} />
                <figcaption>Preview for a ₹1,000 fee. Scan it with your own phone to check it opens your account.</figcaption>
              </figure>
            )}
          </div>
        )}
      </fieldset>

      {save.error && <small className="field-error">{save.error}</small>}
      {test && <p className={test.ok ? "field-ok" : "field-error"}>{test.message}</p>}
      <div className="row-actions">
        <Button
          icon="Save"
          disabled={save.busy}
          onClick={() =>
            save.run(async () => {
              setTest(null)
              await call("PUT", "/admin/payment-settings", {
                provider: f.provider,
                razorpayKeyId: f.razorpayKeyId || null,
                ...(f.razorpayKeySecret ? { razorpayKeySecret: f.razorpayKeySecret } : {}),
                ...(f.razorpayWebhookSecret ? { razorpayWebhookSecret: f.razorpayWebhookSecret } : {}),
                cashfreeAppId: f.cashfreeAppId || null,
                ...(f.cashfreeSecret ? { cashfreeSecret: f.cashfreeSecret } : {}),
                cashfreeSandbox: f.cashfreeSandbox,
                upiEnabled: f.upiEnabled,
                upiId: f.upiId || null,
                upiName: f.upiName.trim() || null,
                upiNote: f.upiNote.trim() || null,
              })
              toast("Payment settings saved")
              await reload()
            })
          }
        >
          {save.busy ? "Saving…" : "Save"}
        </Button>
        {(f.provider === "razorpay" || f.provider === "cashfree") && s?.onlineReady && (
          <Button
            variant="secondary"
            icon="PlugZap"
            disabled={save.busy}
            onClick={() =>
              save.run(async () => {
                setTest(await call<{ ok: boolean; message: string }>("POST", "/admin/payment-settings/test").catch((e) => ({ ok: false, message: errorMessage(e) })))
              })
            }
          >
            Test connection
          </Button>
        )}
      </div>
    </section>
  )
}

// ═════════════════════════════════════════════════════════════════════════
// Fees page: UPI payments waiting for confirmation (staff with fee access)
// ═════════════════════════════════════════════════════════════════════════
interface Claim {
  id: string
  amount: number
  utr: string
  createdAt: string
  invoice: { period: string; amount: number; amountPaid: number; batch: { name: string } | null }
  membership: { rollNo: string | null; displayName: string | null; user: { name: string } }
}

export function UpiClaimsPanel({ onChanged }: { onChanged?: () => void }) {
  const call = useTenantCall()
  const { toast } = useApp()
  const { data, reload } = useTenantData<{ items: Claim[]; total: number }>("/admin/upi-claims?status=pending&limit=50")
  const [busy, setBusy] = useState<string | null>(null)
  const [rejecting, setRejecting] = useState<Claim | null>(null)
  const [reason, setReason] = useState("")
  const [err, setErr] = useState<string | null>(null)
  if (!data || data.items.length === 0) return null

  const decide = async (c: Claim, confirm: boolean) => {
    setBusy(c.id)
    setErr(null)
    try {
      await call("POST", `/admin/upi-claims/${c.id}/${confirm ? "confirm" : "reject"}`, confirm ? undefined : { reason: reason.trim() })
      toast(confirm ? `${(c.amount / 100).toLocaleString("en-IN")} recorded with a receipt` : "Marked as not received")
      setRejecting(null)
      setReason("")
      await reload()
      onChanged?.()
    } catch (e) {
      setErr(errorMessage(e))
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="panel attention-panel">
      <div className="panel-header">
        <div>
          <h2>UPI payments to check ({data.total})</h2>
          <p>Students paid to your UPI ID. Find each transaction ID in your bank or UPI app, then confirm.</p>
        </div>
      </div>
      {err && <p className="field-error">{err}</p>}
      <div className="claim-list">
        {data.items.map((c) => (
          <div key={c.id} className="claim">
            <span>
              <strong>
                ₹{(c.amount / 100).toLocaleString("en-IN")} · {c.membership.displayName || c.membership.user.name}
                {c.membership.rollNo ? ` (Roll ${c.membership.rollNo})` : ""}
              </strong>
              <small>
                UTR <code>{c.utr}</code> · {c.invoice.period}
                {c.invoice.batch ? ` · ${c.invoice.batch.name}` : ""} · reported {new Date(c.createdAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}
              </small>
            </span>
            {rejecting?.id === c.id ? (
              <span className="reject-box">
                <input autoFocus placeholder="Why? The student sees this" value={reason} onChange={(e) => setReason(e.target.value)} />
                <Button variant="danger" disabled={busy === c.id || reason.trim().length < 3} onClick={() => void decide(c, false)}>
                  Not received
                </Button>
                <Button variant="ghost" onClick={() => setRejecting(null)}>
                  Cancel
                </Button>
              </span>
            ) : (
              <span className="row-actions">
                <Button icon="Check" disabled={busy === c.id} onClick={() => void decide(c, true)}>
                  Received
                </Button>
                <Button variant="secondary" disabled={busy === c.id} onClick={() => setRejecting(c)}>
                  Not received
                </Button>
              </span>
            )}
          </div>
        ))}
      </div>
    </section>
  )
}
