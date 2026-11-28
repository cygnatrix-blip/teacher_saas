/**
 * Super admin: Domains, Integrations, File storage.
 * All data comes from /api/v1/platform/* (platform admin only, enforced on the server).
 */
import { useCallback, useEffect, useState } from "react"
import { api, errorMessage } from "./api"
import { Badge, Button, EmptyState, Icon, PageHeader, StatCard, useApp } from "./ui"

// ── tiny data hook for /platform endpoints ──
function usePlatformData<T>(path: string) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const reload = useCallback(async () => {
    setLoading(true)
    try {
      setData(await api<T>("GET", `/platform${path}`))
      setError(null)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setLoading(false)
    }
  }, [path])
  useEffect(() => {
    void reload()
  }, [reload])
  return { data, error, loading, reload }
}

const fmtBytes = (b: number | null | undefined) => {
  if (b == null) return "—"
  if (b < 1024) return `${b} B`
  const units = ["KB", "MB", "GB", "TB"]
  let v = b / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`
}
const fmtWhen = (d: string | null) =>
  d ? new Date(d).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "Never"

function CopyField({ value, label }: { value: string; label?: string }) {
  const { toast } = useApp()
  return (
    <span className="copy-field">
      <code>{value}</code>
      <button
        type="button"
        className="icon-button"
        aria-label={`Copy ${label ?? "value"}`}
        onClick={() => void navigator.clipboard.writeText(value).then(() => toast("Copied"))}
      >
        <Icon name="Copy" size={14} />
      </button>
    </span>
  )
}

// ═════════════════════════════════════════════════════════════════════════
// Domains
// ═════════════════════════════════════════════════════════════════════════
type DomainStatus = "requested" | "verified" | "active" | "failed" | "disabled"
interface DomainRow {
  id: string
  domain: string
  status: DomainStatus
  isPrimary: boolean
  sslStatus: string
  verifiedAt: string | null
  activatedAt: string | null
  lastCheckedAt: string | null
  problem: string | null
  parkedAt: string | null
  consecutiveFailures: number
  dns: { zone?: string; records: { type: string; name: string; host?: string; value: string; purpose: string }[]; notes: string[] } | null
  tenant: { id: string; name: string; slug: string; plan: string }
}
interface DomainHosting {
  mode: "auto_tls" | "parked"
  appHost: string
  ips: string[]
  target: string
  txtRequired?: boolean
}
/** DNS is right but the domain isn't on the web server yet (parked hosting only). */
const needsParking = (d: DomainRow, h?: DomainHosting) => h?.mode === "parked" && d.status === "verified" && !d.parkedAt
const DOMAIN_TONE: Record<DomainStatus, "neutral" | "success" | "warning" | "brand" | "danger"> = {
  requested: "warning",
  verified: "brand",
  active: "success",
  failed: "danger",
  disabled: "neutral",
}
const DOMAIN_LABEL: Record<DomainStatus, string> = {
  requested: "Waiting for DNS",
  verified: "DNS OK · waiting for HTTPS",
  active: "Live",
  failed: "Broken",
  disabled: "Removed",
}

export function PlatformDomains() {
  const { toast } = useApp()
  const [status, setStatus] = useState<"" | DomainStatus>("")
  const [search, setSearch] = useState("")
  const q = new URLSearchParams({ limit: "100", ...(status ? { status } : {}), ...(search.trim() ? { search: search.trim() } : {}) })
  const { data, error, loading, reload } = usePlatformData<{ items: DomainRow[]; total: number; hosting?: DomainHosting }>(`/domains?${q}`)
  const [open, setOpen] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const items = data?.items ?? []
  const hosting = data?.hosting
  const parked = hosting?.mode === "parked"
  const count = (s: DomainStatus) => items.filter((d) => d.status === s).length
  const toPark = items.filter((d) => needsParking(d, hosting)).length

  const act = async (id: string, action: "verify" | "disable" | "parked" | "unparked", confirmText?: string) => {
    if (confirmText && !window.confirm(confirmText)) return
    setBusy(id)
    try {
      const r =
        action === "parked" || action === "unparked"
          ? await api<{ domain: DomainRow }>("POST", `/platform/domains/${id}/parked`, { parked: action === "parked" })
          : await api<{ domain: DomainRow }>("POST", `/platform/domains/${id}/${action}`)
      toast(
        action === "disable"
          ? "Domain removed"
          : action === "unparked"
            ? "Marked as not parked"
            : r.domain.status === "active"
              ? "Live with HTTPS"
              : `Checked: ${r.domain.problem ?? DOMAIN_LABEL[r.domain.status]}`,
      )
      await reload()
    } catch (e) {
      toast(errorMessage(e))
    } finally {
      setBusy(null)
    }
  }

  return (
    <>
      <PageHeader
        eyebrow="Operations"
        title="Custom domains"
        description="Every institute domain: DNS records to create, verification status, HTTPS and health checks."
      />
      <div className="quick-stats admin-stats">
        <StatCard label="Waiting for DNS" value={String(count("requested"))} detail="Records not found yet" icon="Hourglass" tone="warning" />
        {parked ? (
          <StatCard label="Add in hPanel" value={String(toPark)} detail="DNS correct, not parked yet" icon="ServerCog" tone={toPark ? "warning" : "brand"} />
        ) : (
          <StatCard label="Waiting for HTTPS" value={String(count("verified"))} detail="Certificate being issued" icon="ShieldCheck" tone="brand" />
        )}
        <StatCard label="Live" value={String(count("active"))} detail="Serving the institute’s site" icon="Globe" tone="success" />
        <StatCard label="Broken" value={String(count("failed"))} detail="DNS stopped pointing to us" icon="TriangleAlert" tone="warning" />
      </div>
      {parked && hosting && (
        <section className="callout callout-info domain-howto">
          <strong>How custom domains go live on this server</strong>
          <ol>
            <li>
              The institute adds its domain and creates the DNS records shown
              {hosting.txtRequired ? " (a TXT record proving ownership, and" : " ("} an A record to {hosting.ips.join(", ") || "our server IP"} or a CNAME to{" "}
              {hosting.target}).
            </li>
            <li>
              When DNS checks pass, you get an email.
              {hosting.txtRequired ? "" : " Check that the domain really belongs to that institute (parking it is the ownership check)."} In hPanel open Websites →{" "}
              {hosting.appHost} → Domains → Parked domains, and add the domain.
            </li>
            <li>
              Press <b>Mark as parked</b>. It goes live once HTTPS answers. If the certificate isn’t ready yet, press <b>Retry HTTPS</b> later; we also retry every 10 minutes.
            </li>
            <li>When you remove a domain here, also remove it from Parked domains in hPanel.</li>
          </ol>
        </section>
      )}
      <div className="toolbar">
        <input className="control" placeholder="Search domain or institute link" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select className="control" value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
          <option value="">All (except removed)</option>
          {(Object.keys(DOMAIN_LABEL) as DomainStatus[]).map((s) => (
            <option key={s} value={s}>
              {DOMAIN_LABEL[s]}
            </option>
          ))}
        </select>
        <Button variant="ghost" icon="RefreshCw" onClick={() => void reload()}>
          Refresh
        </Button>
      </div>
      {error && <EmptyState icon="TriangleAlert" title="Couldn’t load domains" text={error} />}
      {!error && !loading && items.length === 0 && (
        <EmptyState icon="Globe" title="No domains" text="Institutes request their own domain under Website → Domain, or you can add one from Teachers." />
      )}
      <div className="domain-list">
        {items.map((d) => (
          <article key={d.id} className="domain-card">
            <header>
              <div>
                <strong className="domain-name">{d.domain}</strong>
                <small>
                  {d.tenant.name} · /{d.tenant.slug} · {d.tenant.plan}
                  {d.isPrimary ? " · primary" : ""}
                </small>
              </div>
              <Badge tone={needsParking(d, hosting) ? "warning" : DOMAIN_TONE[d.status]}>
                {needsParking(d, hosting) ? "DNS OK · add in hPanel" : DOMAIN_LABEL[d.status]}
              </Badge>
            </header>
            <dl className="domain-facts">
              <div>
                <dt>Last check</dt>
                <dd>{fmtWhen(d.lastCheckedAt)}</dd>
              </div>
              <div>
                <dt>DNS verified</dt>
                <dd>{fmtWhen(d.verifiedAt)}</dd>
              </div>
              <div>
                <dt>Live since</dt>
                <dd>{fmtWhen(d.activatedAt)}</dd>
              </div>
              {parked && (
                <div>
                  <dt>Parked in hPanel</dt>
                  <dd>{d.parkedAt ? fmtWhen(d.parkedAt) : "Not yet"}</dd>
                </div>
              )}
              <div>
                <dt>HTTPS</dt>
                <dd>{d.sslStatus}</dd>
              </div>
              <div>
                <dt>Failed checks in a row</dt>
                <dd className={d.consecutiveFailures ? "text-danger" : ""}>{d.consecutiveFailures}</dd>
              </div>
            </dl>
            {needsParking(d, hosting) && hosting ? (
              <div className="domain-next">
                <p>
                  <Icon name="ListChecks" size={14} /> <b>Next:</b> hPanel → Websites → {hosting.appHost} → Domains → Parked domains → add
                </p>
                <CopyField value={d.domain} label="domain" />
              </div>
            ) : (
              d.problem && (
                <p className="domain-problem">
                  <Icon name="TriangleAlert" size={14} /> {d.problem}
                </p>
              )
            )}
            {d.dns && (
              <>
                <button type="button" className="link-button" onClick={() => setOpen(open === d.id ? null : d.id)}>
                  {open === d.id ? "Hide DNS records" : `Show the ${d.dns.records.length} DNS records to create`}
                </button>
                {open === d.id && (
                  <div className="dns-table" role="table" aria-label={`DNS records for ${d.domain}`}>
                    <div className="dns-row dns-head" role="row">
                      <span role="columnheader">Type</span>
                      <span role="columnheader">Host (type this)</span>
                      <span role="columnheader">Value</span>
                      <span role="columnheader">Why</span>
                    </div>
                    {d.dns.records.map((r, i) => (
                      <div className="dns-row" role="row" key={i}>
                        <span role="cell">
                          <Badge tone="brand">{r.type}</Badge>
                        </span>
                        <span role="cell">
                          <CopyField value={r.host ?? r.name} label="host" />
                          {r.host && r.host !== r.name && <small className="dns-fullname">= {r.name}</small>}
                        </span>
                        <span role="cell">
                          <CopyField value={r.value} label="value" />
                        </span>
                        <span role="cell">{r.purpose === "ownership" ? "Proves they own it" : "Points it to Classora"}</span>
                      </div>
                    ))}
                    <ul className="plain-list">
                      {d.dns.notes.map((n) => (
                        <li key={n}>{n}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            )}
            {d.status !== "disabled" && (
              <div className="row-actions">
                {needsParking(d, hosting) && (
                  <Button icon="Check" disabled={busy === d.id} onClick={() => void act(
                        d.id,
                        "parked",
                        `Did you add ${d.domain} as a parked domain of ${hosting?.appHost} in hPanel?${hosting?.txtRequired ? "" : `

This also confirms ${d.domain} belongs to ${d.tenant.name}.`}`,
                      )}>
                    Mark as parked
                  </Button>
                )}
                <Button variant="secondary" icon="RefreshCw" disabled={busy === d.id} onClick={() => void act(d.id, "verify")}>
                  {busy === d.id ? "Checking…" : parked && d.parkedAt && d.sslStatus !== "issued" ? "Retry HTTPS" : "Check now"}
                </Button>
                {parked && d.parkedAt && (
                  <Button variant="ghost" icon="Undo2" disabled={busy === d.id} onClick={() => void act(d.id, "unparked", `Mark ${d.domain} as NOT parked? Use this if you removed it in hPanel.`)}>
                    Not parked
                  </Button>
                )}
                <Button
                  variant="ghost"
                  icon="Trash2"
                  disabled={busy === d.id}
                  onClick={() => void act(d.id, "disable", `Remove ${d.domain}? The institute’s site keeps working at /${d.tenant.slug}.${parked ? " Also remove it from Parked domains in hPanel." : ""}`)}
                >
                  Remove
                </Button>
              </div>
            )}
          </article>
        ))}
      </div>
    </>
  )
}

// ═════════════════════════════════════════════════════════════════════════
// Integrations
// ═════════════════════════════════════════════════════════════════════════
interface Integrations {
  googleDrive: { clientId: string | null; hasClientSecret: boolean; redirectUri: string; scope: string; javascriptOrigin: string }
  email: { configured: boolean; from: string | null; host: string | null; delivery: string }
  payments: { note: string }
}

export function PlatformIntegrations() {
  const { toast } = useApp()
  const { data, error, reload } = usePlatformData<Integrations>("/integrations")
  const [clientId, setClientId] = useState("")
  const [clientSecret, setClientSecret] = useState("")
  const [busy, setBusy] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  useEffect(() => {
    if (data) setClientId(data.googleDrive.clientId ?? "")
  }, [data])
  const g = data?.googleDrive
  const ready = Boolean(g?.clientId && g.hasClientSecret)

  return (
    <>
      <PageHeader eyebrow="Operations" title="Integrations" description="Platform-wide connections. Secrets are stored encrypted and never shown again." />
      {error && <EmptyState icon="TriangleAlert" title="Couldn’t load integrations" text={error} />}
      {data && (
        <div className="settings-stack wide">
          <section className="panel form-panel">
            <div className="panel-header">
              <div>
                <h2>Google Drive (institutes’ own file storage)</h2>
                <p>Lets each institute connect its own Google Drive. Classora only sees files it creates there.</p>
              </div>
              <Badge tone={ready ? "success" : "warning"}>{ready ? "Switched on" : "Not set up"}</Badge>
            </div>
            <div className="form-grid">
              <label>
                Client ID
                <input value={clientId} placeholder="…apps.googleusercontent.com" onChange={(e) => setClientId(e.target.value)} />
              </label>
              <label>
                Client secret
                <input
                  type="password"
                  autoComplete="new-password"
                  value={clientSecret}
                  placeholder={g?.hasClientSecret ? "Saved: leave empty to keep it" : "GOCSPX-…"}
                  onChange={(e) => setClientSecret(e.target.value)}
                />
              </label>
            </div>
            {saveError && <small className="field-error">{saveError}</small>}
            <div className="row-actions">
              <Button
                icon="Save"
                disabled={busy}
                onClick={async () => {
                  setBusy(true)
                  setSaveError(null)
                  try {
                    await api("PUT", "/platform/integrations/google", { clientId: clientId.trim(), ...(clientSecret.trim() ? { clientSecret: clientSecret.trim() } : {}) })
                    setClientSecret("")
                    toast("Google Drive settings saved")
                    await reload()
                  } catch (e) {
                    setSaveError(errorMessage(e))
                  } finally {
                    setBusy(false)
                  }
                }}
              >
                {busy ? "Saving…" : "Save"}
              </Button>
            </div>
            <details className="setup-guide" open={!ready}>
              <summary>How to get these keys (once, about 20 minutes)</summary>
              <ol>
                <li>
                  Sign in at <a href="https://console.cloud.google.com" target="_blank" rel="noreferrer">console.cloud.google.com</a> with a
                  company Google account. Create a project named <strong>Classora</strong> and select it.
                </li>
                <li>
                  <strong>APIs &amp; Services → Library</strong>: search <strong>Google Drive API</strong> and press <strong>Enable</strong>.
                </li>
                <li>
                  <strong>OAuth consent screen</strong> (or <em>Google Auth Platform</em>): app name <strong>Classora</strong>, your support email,
                  home page and privacy/terms links on your site, authorised domain <CopyField value={new URL(g!.javascriptOrigin).hostname.split(".").slice(-2).join(".")} />.
                  Audience: <strong>External</strong>.
                </li>
                <li>
                  <strong>Data access → Add or remove scopes</strong>: tick only <CopyField value={g!.scope} />. Don’t add other Drive scopes:
                  they need Google’s paid security review.
                </li>
                <li>
                  <strong>Audience → Publish app</strong> so it shows <em>In production</em>. While in “Testing”, Google cancels each connection
                  after 7 days.
                </li>
                <li>
                  <strong>Credentials → Create credentials → OAuth client ID</strong>, type <strong>Web application</strong>. Under
                  <strong> Authorised redirect URIs</strong> add exactly:
                  <br />
                  <CopyField value={g!.redirectUri} label="redirect URI" />
                </li>
                <li>Copy the Client ID and Client secret into the boxes above and press Save.</li>
              </ol>
              <p className="inline-note">
                “redirect_uri_mismatch” means the redirect URI differs by even one character (https, no trailing slash). Institutes then connect
                from <strong>Settings → Storage</strong>.
              </p>
            </details>
          </section>

          <section className="panel form-panel">
            <div className="panel-header">
              <div>
                <h2>Platform email</h2>
                <p>Classora’s own account: only for teacher and institute sign-up, approval and rejection emails.</p>
              </div>
              <Badge tone={data.email.configured ? "success" : "warning"}>{data.email.configured ? "Working" : "Not set up"}</Badge>
            </div>
            <p className="inline-note">
              {data.email.configured
                ? `Sending as ${data.email.from} through ${data.email.host}${data.email.delivery === "log" ? " (log-only mode: not really sending)" : ""}.`
                : "Set SMTP_HOST, SMTP_USER, SMTP_PASS and SMTP_FROM on the server."}{" "}
              Institutes send to their own students from their own email (Settings → Email).
            </p>
          </section>

          <section className="panel form-panel">
            <div className="panel-header">
              <div>
                <h2>Fee payments</h2>
              </div>
              <Badge tone="brand">Per institute</Badge>
            </div>
            <p className="inline-note">{data.payments.note}</p>
          </section>
        </div>
      )}
    </>
  )
}

// ═════════════════════════════════════════════════════════════════════════
// File storage
// ═════════════════════════════════════════════════════════════════════════
interface StorageRow {
  tenant: { id: string; name: string; slug: string }
  server: { files: number; bytes: number }
  drive: {
    files: number
    bytes: number
    pending: number
    failed: number
    onlyInDrive: number
    accounts: { email: string; status: string; quotaLimitBytes: number | null; quotaUsedBytes: number | null; lastError: string | null }[]
  }
  policy: { keepServerCopy: boolean; consentNote: string | null; decidedAt: string | null; restoreRequested: boolean }
}

export function PlatformStorage() {
  const { toast } = useApp()
  const { data, error, loading, reload } = usePlatformData<{ items: StorageRow[] }>("/storage")
  const [deciding, setDeciding] = useState<StorageRow | null>(null)
  const [note, setNote] = useState("")
  const [busy, setBusy] = useState(false)
  const [actError, setActError] = useState<string | null>(null)
  const items = data?.items ?? []
  const totalServer = items.reduce((s, r) => s + r.server.bytes, 0)
  const totalDrive = items.reduce((s, r) => s + r.drive.bytes, 0)

  const post = async (path: string, body?: unknown, done?: string) => {
    setBusy(true)
    setActError(null)
    try {
      await api("POST", `/platform/storage${path}`, body)
      if (done) toast(done)
      setDeciding(null)
      setNote("")
      await reload()
    } catch (e) {
      setActError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <PageHeader
        eyebrow="Operations"
        title="File storage"
        description="How much each institute stores on our server and in its own Google Drive. Server copies are removed only with the institute’s recorded agreement."
      />
      <div className="quick-stats admin-stats">
        <StatCard label="On our server" value={fmtBytes(totalServer)} detail={`${items.reduce((s, r) => s + r.server.files, 0)} files`} icon="HardDrive" tone="brand" />
        <StatCard label="In institutes’ Drives" value={fmtBytes(totalDrive)} detail={`${items.reduce((s, r) => s + r.drive.files, 0)} files`} icon="Cloud" tone="success" />
        <StatCard label="Waiting to copy" value={String(items.reduce((s, r) => s + r.drive.pending, 0))} detail="Copied every 5 minutes" icon="Hourglass" tone="info" />
        <StatCard label="Failed to copy" value={String(items.reduce((s, r) => s + r.drive.failed, 0))} detail="Check the institute’s Drive" icon="TriangleAlert" tone="warning" />
      </div>
      {error && <EmptyState icon="TriangleAlert" title="Couldn’t load storage" text={error} />}
      {!loading && !error && items.length === 0 && <EmptyState icon="HardDrive" title="No institutes yet" text="" />}
      {items.length > 0 && (
        <section className="panel table-panel">
          <div className="data-table storage-table">
            <div className="table-row table-head">
              <span>Institute</span>
              <span>Server</span>
              <span>Google Drive</span>
              <span>Server copies</span>
              <span></span>
            </div>
            {items.map((r) => (
              <div className="table-row" key={r.tenant.id}>
                <span>
                  <strong>{r.tenant.name}</strong>
                  <small>/{r.tenant.slug}</small>
                </span>
                <span>
                  {fmtBytes(r.server.bytes)}
                  <small>{r.server.files} files</small>
                </span>
                <span>
                  {r.drive.accounts.length === 0 ? (
                    <small>Not connected</small>
                  ) : (
                    r.drive.accounts.map((a) => (
                      <small key={a.email} className={a.status !== "active" ? "text-danger" : ""}>
                        {a.email} · {fmtBytes(a.quotaUsedBytes)} of {a.quotaLimitBytes ? fmtBytes(a.quotaLimitBytes) : "∞"}
                        {a.status === "reconnect" ? " · needs reconnect" : ""}
                      </small>
                    ))
                  )}
                  {r.drive.accounts.length > 0 && (
                    <small>
                      {r.drive.files} copied · {r.drive.pending} waiting{r.drive.failed ? ` · ${r.drive.failed} failed` : ""}
                    </small>
                  )}
                </span>
                <span>
                  {r.policy.restoreRequested ? (
                    <Badge tone="brand">Bringing back</Badge>
                  ) : r.policy.keepServerCopy ? (
                    <Badge tone="success">Kept</Badge>
                  ) : (
                    <Badge tone="warning">Removed ({r.drive.onlyInDrive} in Drive only)</Badge>
                  )}
                  {r.policy.consentNote && <small title={r.policy.consentNote}>“{r.policy.consentNote}”</small>}
                </span>
                <span className="row-actions">
                  {r.policy.keepServerCopy && r.drive.accounts.some((a) => a.status === "active") && (
                    <Button variant="secondary" onClick={() => setDeciding(r)}>
                      Remove server copies…
                    </Button>
                  )}
                  {(!r.policy.keepServerCopy || r.drive.onlyInDrive > 0) && !r.policy.restoreRequested && (
                    <Button variant="secondary" disabled={busy} onClick={() => void post(`/${r.tenant.id}/restore`, undefined, "Files will be copied back to the server in a few minutes")}>
                      Bring files back
                    </Button>
                  )}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}
      {deciding && (
        <div className="drawer-backdrop" onClick={() => !busy && setDeciding(null)}>
          <div className="guard-card exam-confirm" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <h2>Remove server copies for {deciding.tenant.name}?</h2>
            <p>
              Files already copied to their Google Drive will be deleted from our server, now and every night for new files. Students still
              open them normally (served from Drive). If their Drive is disconnected or full, those files can’t be opened until you bring
              them back.
            </p>
            <label>
              How did the institute agree? (kept on record)
              <input value={note} placeholder="e.g. Owner agreed by email on 10 Nov" onChange={(e) => setNote(e.target.value)} />
            </label>
            {actError && <small className="field-error">{actError}</small>}
            <div className="class-actions">
              <Button
                variant="danger"
                disabled={busy || note.trim().length < 5}
                onClick={() => void post(`/${deciding.tenant.id}/policy`, { keepServerCopy: false, consentNote: note.trim() }, "Server copies will be removed in the next few minutes")}
              >
                {busy ? "Saving…" : "Remove server copies"}
              </Button>
              <Button variant="secondary" disabled={busy} onClick={() => setDeciding(null)}>
                Cancel
              </Button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
