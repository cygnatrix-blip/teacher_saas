/**
 * Student & parent portal (/:slug/app/*): real data from /api/v1/t/<slug>/me/*.
 * Parents view one linked child at a time (?studentId=<child user id>).
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from "react"
import { Link } from "./tenant-router"
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts"
import { api, displayUrl, siteUrl } from "./api"
import {
  DAYS,
  Drawer,
  Loadable,
  fmtDate,
  fmtDay,
  fmtMon,
  greeting,
  initialsOf,
  inr,
  longToday,
  monthLabel,
  newIdempotencyKey,
  nowHHMM,
  shiftMonth,
  thisMonth,
  to12h,
  todayIST,
  todayKey,
  useAction,
  useTenantCall,
  useTenantData,
  type Slot,
} from "./portal"
import { useTenantSlug } from "./tenant-router"
import { OpenMaterial } from "./material-link"
import { UpiQr, upiLink } from "./settings-storage-payments"
import {
  Avatar,
  Badge,
  Button,
  EmptyState,
  Icon,
  PageHeader,
  StatCard,
  useApp,
} from "./ui"

// ── API shapes ───────────────────────────────────────────────────────────
interface InvoiceRow {
  id: string
  amount: number
  amountPaid: number
  dueDate: string
  status: "due" | "partial" | "paid" | "waived"
  period: string
  batch?: { name: string } | null
  payments?: { id: string; amount: number; method: string; paidAt: string; receiptNo: string }[]
}
interface DashboardData {
  student: { membershipId: string; displayName: string | null; rollNo: string | null }
  batches: { id: string; name: string; subject: string | null; scheduleJson: Slot[] | null; color: string | null }[]
  attendance: { month: string; present: number; absent: number; late: number; leave: number; total: number; percentage: number }
  fees: { outstandingPaise: number; nextDue: InvoiceRow | null }
  notices: NoticeRow[]
  recentMarks: { marks: string | number; remark: string | null; test: { title: string; maxMarks: number; date: string } }[]
}
interface NoticeRow {
  id: string
  title: string
  body: string
  createdAt: string
  batch?: { name: string } | null
}
interface MaterialRow {
  id: string
  title: string
  type: string
  fileUrl: string | null
  fileId: string | null
  sizeBytes: number | null
  createdAt: string
  batch: { name: string } | null
}
interface TestRow {
  id: string
  title: string
  maxMarks: number
  date: string
  batch: { name: string }
  myMarks: string | number | null
  remark: string | null
  classAverage: string | number | null
}

// ── Parent: which child (shared across pages, remembered per site) ────────
const childListeners = new Set<() => void>()
const childKey = (slug: string) => `classora-child-${slug}`
function readChild(slug: string) {
  try {
    return localStorage.getItem(childKey(slug))
  } catch {
    return null
  }
}
function setChild(slug: string, id: string) {
  try {
    localStorage.setItem(childKey(slug), id)
  } catch {
    /* ignore */
  }
  childListeners.forEach((l) => l())
}
function useChild(): string | null {
  const slug = useTenantSlug()!
  return useSyncExternalStore(
    (l) => {
      childListeners.add(l)
      return () => childListeners.delete(l)
    },
    () => readChild(slug),
  )
}

/** Path for a /me endpoint, with the selected child appended for parents. */
export function useMePath(path: string) {
  const { session } = useApp()
  const child = useChild()
  if (session?.role !== "parent" || !child) return path
  return `${path}${path.includes("?") ? "&" : "?"}studentId=${child}`
}

interface ChildRow {
  id: string
  name: string
  membership: { id: string; status: string } | null
}

/** Parents: pick the child to view. Renders nothing for students. */
export function ChildSwitch() {
  const { session } = useApp()
  const slug = useTenantSlug()!
  const child = useChild()
  const isParent = session?.role === "parent"
  const { data } = useTenantData<{ items: ChildRow[] }>(isParent ? "/me/children" : null)
  const here = (data?.items ?? []).filter((c) => c.membership?.status === "active")
  useEffect(() => {
    if (isParent && here.length && !here.some((c) => c.id === child)) setChild(slug, here[0].id)
  }, [isParent, here, child, slug])
  if (!isParent || here.length < 2) return null
  return (
    <div className="child-switch">
      <Icon name="Users" size={16} />
      <span className="inline-note">Viewing</span>
      <select className="control" value={child ?? ""} onChange={(e) => setChild(slug, e.target.value)}>
        {here.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
    </div>
  )
}

/** Friendly screen when a parent has no linked child here yet. */
export function NoChild({ error }: { error: string | null }) {
  const { tenant } = useApp()
  if (!error?.includes("linked student")) return <EmptyState icon="TriangleAlert" title="Couldn’t load this" text={error ?? ""} />
  return (
    <EmptyState
      icon="Link"
      title="No child linked yet"
      text={`Ask ${tenant.name} to link your account to your child (Students → profile → Link a parent).`}
    />
  )
}

/** Next class from weekly schedules (IST). */
function nextClass(batches: DashboardData["batches"]) {
  const today = DAYS.indexOf(todayKey())
  const now = nowHHMM()
  let best: { b: DashboardData["batches"][number]; s: Slot; inDays: number } | null = null
  for (const b of batches) {
    for (const s of b.scheduleJson ?? []) {
      let inDays = (DAYS.indexOf(s.day) - today + 7) % 7
      if (inDays === 0 && s.end <= now) inDays = 7
      if (!best || inDays < best.inDays || (inDays === best.inDays && s.start < best.s.start)) best = { b, s, inDays }
    }
  }
  return best
}

const pct = (marks: string | number, max: number) => Math.round((Number(marks) / max) * 100)
const grade = (p: number) => (p >= 90 ? "Excellent" : p >= 75 ? "Very good" : p >= 60 ? "Good" : p >= 40 ? "Needs practice" : "Needs attention")
const isOpen = (i: InvoiceRow) => i.status === "due" || i.status === "partial"

function monthlyAverages(tests: TestRow[]) {
  const by = new Map<string, number[]>()
  for (const t of tests) {
    if (t.myMarks == null) continue
    const m = t.date.slice(0, 7)
    by.set(m, [...(by.get(m) ?? []), pct(t.myMarks, t.maxMarks)])
  }
  return [...by.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-6)
    .map(([m, xs]) => ({ month: monthLabel(m).slice(0, 3), score: Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) }))
}

function ScoreChart({ data, id, height }: { data: { month: string; score: number }[]; id: string; height: number }) {
  if (!data.length) return <EmptyState icon="ChartNoAxesCombined" title="No results yet" text="Your scores appear here after your first test." />
  return (
    <ResponsiveContainer width="100%" height={height}>
      <AreaChart data={data}>
        <defs>
          <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor="var(--brand)" stopOpacity={0.22} />
            <stop offset="95%" stopColor="var(--brand)" stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} stroke="#edf1f6" />
        <XAxis dataKey="month" axisLine={false} tickLine={false} />
        <YAxis domain={[0, 100]} axisLine={false} tickLine={false} />
        <Tooltip formatter={(v) => `${v}%`} />
        <Area type="monotone" dataKey="score" stroke="var(--brand)" strokeWidth={3} fill={`url(#${id})`} />
      </AreaChart>
    </ResponsiveContainer>
  )
}

// ═════════════════════════════════════════════════════════════════════════
export function StudentDashboard() {
  const { tenant, session } = useApp()
  const dash = useTenantData<DashboardData>(useMePath("/me/dashboard"))
  const materials = useTenantData<{ items: MaterialRow[] }>(useMePath("/me/materials"))
  const tests = useTenantData<{ items: TestRow[] }>(useMePath("/me/tests"))
  const d = dash.data
  const first = (session?.name ?? "").split(" ")[0]

  if (dash.error) {
    return (
      <>
        <ChildSwitch />
        <NoChild error={dash.error} />
      </>
    )
  }
  const next = d ? nextClass(d.batches) : null
  const due = d?.fees.nextDue
  const dueLeft = due ? Math.ceil((new Date(due.dueDate).getTime() - Date.now()) / 86400000) : 0
  const latest = d?.recentMarks[0]
  const weekAgo = Date.now() - 7 * 86400000
  const newMaterials = (materials.data?.items ?? []).filter((m) => new Date(m.createdAt).getTime() > weekAgo).length
  const notice = d?.notices[0]

  return (
    <>
      <ChildSwitch />
      <PageHeader
        eyebrow={longToday()}
        title={`${greeting()}${first ? `, ${first}` : ""}.`}
        description={session?.role === "parent" && d ? `Here’s how ${d.student.displayName ?? "your child"} is doing.` : "Here’s what’s happening with your learning today."}
      />
      <div className="student-summary">
        <div className="next-class-card">
          {next ? (
            <>
              <div className="next-class-top">
                <Badge tone={next.inDays === 0 ? "success" : "brand"}>
                  {next.inDays === 0 && <span className="live-dot" />}
                  {next.inDays === 0 ? "Today" : next.inDays === 1 ? "Tomorrow" : `In ${next.inDays} days`}
                </Badge>
                <span>
                  {to12h(next.s.start)}–{to12h(next.s.end)}
                </span>
              </div>
              <div>
                <span className="subject-icon">
                  <Icon name="BookOpen" size={25} />
                </span>
                <div>
                  <small>{(next.b.subject ?? "Class").toUpperCase()}</small>
                  <h2>{next.b.name}</h2>
                  <p>with {tenant.name}</p>
                </div>
              </div>
            </>
          ) : (
            <EmptyState icon="CalendarClock" title={d?.batches.length ? "No schedule yet" : "Not in a batch yet"} text={d?.batches.length ? `${tenant.name} hasn’t set class timings.` : `${tenant.name} will add you to a batch soon.`} />
          )}
        </div>
        <div className="fee-due-card">
          <div>
            <span className="stat-icon stat-warning">
              <Icon name="WalletCards" />
            </span>
            {due ? (
              <Badge tone={dueLeft < 0 ? "danger" : "warning"}>{dueLeft < 0 ? "Overdue" : dueLeft === 0 ? "Due today" : `Due in ${dueLeft} days`}</Badge>
            ) : (
              <Badge tone="success">All paid</Badge>
            )}
          </div>
          <span>{due ? `${/^\d{4}-\d{2}$/.test(due.period) ? monthLabel(due.period) : due.period} fee` : "Fees"}</span>
          <strong>{inr(due ? due.amount - due.amountPaid : 0)}</strong>
          <p>{d && d.fees.outstandingPaise > (due ? due.amount - due.amountPaid : 0) ? `${inr(d.fees.outstandingPaise)} outstanding in total` : due ? `Due ${fmtDate(due.dueDate)}` : "Nothing due right now"}</p>
          <Link to="/app/fees">
            {due ? "View & pay" : "Payment history"} <Icon name="ArrowRight" size={15} />
          </Link>
        </div>
      </div>
      <div className="quick-stats">
        <StatCard
          label="Attendance"
          value={d?.attendance.total ? `${d.attendance.percentage}%` : "–"}
          detail={d?.attendance.total ? `${d.attendance.present + d.attendance.late} of ${d.attendance.total} classes this month` : "No classes marked this month"}
          icon="CalendarCheck"
          tone="success"
        />
        <StatCard
          label="Latest test"
          value={latest ? `${Number(latest.marks)}/${latest.test.maxMarks}` : "–"}
          detail={latest ? `${latest.test.title} · ${grade(pct(latest.marks, latest.test.maxMarks))}` : "No results yet"}
          icon="ClipboardCheck"
          tone="brand"
        />
        <StatCard label="Materials" value={newMaterials ? `${newMaterials} new` : String(materials.data?.items.length ?? 0)} detail={newMaterials ? "Added this week" : "In your library"} icon="LibraryBig" tone="info" />
      </div>
      <div className="dashboard-grid">
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>Your progress</h2>
              <p>Average test score by month</p>
            </div>
          </div>
          <div className="chart-wrap">
            <ScoreChart data={monthlyAverages(tests.data?.items ?? [])} id="studentFill" height={230} />
          </div>
        </section>
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>Recent materials</h2>
              <p>From your batches</p>
            </div>
            <Link to="/app/materials">View all</Link>
          </div>
          <div className="material-list compact">
            {(materials.data?.items ?? []).slice(0, 3).map((m) => (
              <div key={m.id}>
                <span className="file-icon">
                  <Icon name={m.type === "link" ? "Link" : "FileText"} />
                </span>
                <p>
                  <strong>{m.title}</strong>
                  <small>
                    {m.type.toUpperCase()} · {fmtDate(m.createdAt, { day: "numeric", month: "short" })}
                  </small>
                </p>
                <OpenMaterial m={m} className="icon-link" ariaLabel={`Open ${m.title}`}>
                  <Icon name="Download" size={17} />
                </OpenMaterial>
              </div>
            ))}
            {materials.data?.items.length === 0 && <p className="inline-note">No materials shared yet.</p>}
          </div>
        </section>
      </div>
      <section className="panel notice-preview">
        <div className="panel-header">
          <div>
            <h2>Latest notice</h2>
            <p>{notice ? `Posted ${fmtDate(notice.createdAt)} by ${tenant.name}` : `From ${tenant.name}`}</p>
          </div>
          <Link to="/app/notices">All notices</Link>
        </div>
        {notice ? (
          <div>
            <span className="notice-date">
              <strong>{fmtDay(notice.createdAt)}</strong>
              {fmtMon(notice.createdAt)}
            </span>
            <div>
              <Badge tone="brand">{(notice.batch?.name ?? "All students").toUpperCase()}</Badge>
              <h3>{notice.title}</h3>
              <p>{notice.body}</p>
            </div>
            <Icon name="ArrowUpRight" />
          </div>
        ) : (
          <p className="inline-note">No notices yet.</p>
        )}
      </section>
    </>
  )
}

// ═════════════════════════════════════════════════════════════════════════
interface TeacherRow {
  membershipId: string
  role: string
  status: string
  tenant: { id: string; name: string; slug: string; subject: string | null; brandColor: string; url: string }
}

export function TeachersPage() {
  const { tenant } = useApp()
  const slug = useTenantSlug()
  const { data, error, loading } = useTenantData<{ items: TeacherRow[] }>("/me/teachers")
  return (
    <>
      <PageHeader eyebrow="Your learning network" title="My teachers" description="All the teachers and institutes you’ve joined." />
      <Loadable loading={loading} error={error} empty={!loading && data?.items.length === 0}>
        <div className="teacher-cards">
          {data?.items.map((t) => {
            const current = t.tenant.slug === slug
            return (
              <div className={`teacher-card ${current ? "active" : ""}`} key={t.membershipId}>
                <span className="teacher-monogram" style={{ background: t.tenant.brandColor }}>
                  {initialsOf(t.tenant.name)}
                </span>
                <Badge tone={t.status === "active" ? "success" : "warning"}>{current ? "You’re here" : t.status === "active" ? "Active" : "Pending approval"}</Badge>
                <h3>{t.tenant.name}</h3>
                <p>{t.tenant.subject ?? ""}</p>
                <small>{displayUrl(siteUrl(t.tenant.slug))}</small>
                {!current && (
                  <a className="btn btn-secondary" href={`${siteUrl(t.tenant.slug)}/login`}>
                    Open workspace
                  </a>
                )}
              </div>
            )
          })}
          <div className="teacher-card join-new">
            <Icon name="Plus" size={27} />
            <h3>Join another teacher</h3>
            <p>Open their Classora link (like {displayUrl(siteUrl("teachername"))}) and tap “Join classes”. You can use this same account.</p>
          </div>
        </div>
      </Loadable>
      {!data && !loading && !error && <p className="inline-note">{tenant.title}</p>}
    </>
  )
}

// ═════════════════════════════════════════════════════════════════════════
interface AttendanceData {
  month: string
  summary: { present: number; absent: number; late: number; leave: number; total: number; percentage: number }
  records: { date: string; status: "present" | "absent" | "late" | "leave"; batch: { id: string; name: string } }[]
}

export function AttendancePage() {
  const [month, setMonth] = useState(thisMonth())
  const [batchId, setBatchId] = useState("")
  const { data, error, loading } = useTenantData<AttendanceData>(useMePath(`/me/attendance?month=${month}`))
  const records = (data?.records ?? []).filter((r) => !batchId || r.batch.id === batchId)
  const batches = useMemo(() => [...new Map((data?.records ?? []).map((r) => [r.batch.id, r.batch])).values()], [data])

  const byDay = new Map<number, string>()
  for (const r of records) {
    const day = Number(r.date.slice(8, 10))
    // absent beats present when two batches meet on one day
    if (byDay.get(day) !== "absent") byDay.set(day, r.status === "late" ? "present" : r.status === "leave" ? "holiday" : r.status)
  }
  const [y, m] = month.split("-").map(Number)
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate()
  const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7 // Monday-first
  const cells = Array.from({ length: Math.ceil((lead + daysInMonth) / 7) * 7 }, (_, i) => i - lead + 1)
  const today = todayIST()

  const present = records.filter((r) => r.status === "present" || r.status === "late").length
  const counted = records.filter((r) => r.status !== "leave").length
  const rate = counted ? Math.round((present / counted) * 100) : null

  if (error) return <NoChild error={error} />
  return (
    <>
      <ChildSwitch />
      <PageHeader
        eyebrow={monthLabel(month)}
        title="Attendance"
        description={rate != null ? `Attended ${rate}% of classes in ${monthLabel(month).split(" ")[0]}.` : "No classes marked this month yet."}
        action={
          batches.length > 1 ? (
            <select className="control" value={batchId} onChange={(e) => setBatchId(e.target.value)}>
              <option value="">All batches</option>
              {batches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          ) : undefined
        }
      />
      <div className="attendance-layout">
        <section className="panel calendar-panel">
          <div className="calendar-head">
            <button onClick={() => setMonth(shiftMonth(month, -1))} aria-label="Previous month">
              <Icon name="ChevronLeft" />
            </button>
            <h2>{monthLabel(month)}</h2>
            <button onClick={() => setMonth(shiftMonth(month, 1))} disabled={month >= thisMonth()} aria-label="Next month">
              <Icon name="ChevronRight" />
            </button>
          </div>
          <div className="calendar-grid">
            {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
              <span className="weekday" key={d}>
                {d}
              </span>
            ))}
            {cells.map((day, i) => {
              const inMonth = day >= 1 && day <= daysInMonth
              const st = inMonth ? byDay.get(day) : undefined
              const iso = `${month}-${String(day).padStart(2, "0")}`
              return (
                <div key={i} className={`${!inMonth ? "muted" : ""} ${st === "present" ? "present" : ""} ${st === "absent" ? "absent" : ""} ${inMonth && iso === today ? "today" : ""}`}>
                  {inMonth ? day : ""}
                  {st && st !== "holiday" && <i />}
                </div>
              )
            })}
          </div>
          <div className="calendar-legend">
            <span>
              <i className="present-dot" />
              Present
            </span>
            <span>
              <i className="absent-dot" />
              Absent
            </span>
            <span>
              <i className="holiday-dot" />
              No class / leave
            </span>
          </div>
        </section>
        <aside>
          <StatCard
            label="This month"
            value={rate != null ? `${rate}%` : "–"}
            detail={counted ? `${present} of ${counted} classes` : "No classes yet"}
            icon="CalendarCheck"
            tone="success"
          />
          {rate != null && (
            <div className="panel attendance-note">
              <Icon name={rate >= 90 ? "Sparkles" : "Info"} />
              <h3>{rate >= 90 ? "Great consistency!" : rate >= 75 ? "Doing well" : "Let’s improve"}</h3>
              <p>{rate >= 90 ? "You’re above the recommended 90% attendance goal." : "Regular attendance makes a big difference. Aim for 90%."}</p>
            </div>
          )}
          <div className="panel">
            <h3>Recent classes</h3>
            <Loadable loading={loading} error={null} empty={!loading && records.length === 0} emptyIcon="CalendarDays" emptyTitle="No classes" emptyText="">
              <div className="timeline">
                {[...records]
                  .reverse()
                  .slice(0, 6)
                  .map((r) => (
                    <div key={`${r.date}-${r.batch.id}`}>
                      <i />
                      <span>
                        <strong>{r.batch.name}</strong>
                        <small>
                          {fmtDate(r.date, { day: "numeric", month: "short" })} · {r.status[0].toUpperCase() + r.status.slice(1)}
                        </small>
                      </span>
                    </div>
                  ))}
              </div>
            </Loadable>
          </div>
        </aside>
      </div>
    </>
  )
}

// ═════════════════════════════════════════════════════════════════════════
declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => { open: () => void; on: (e: string, cb: (r: unknown) => void) => void }
  }
}

function loadRazorpay(): Promise<void> {
  if (window.Razorpay) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const s = document.createElement("script")
    s.src = "https://checkout.razorpay.com/v1/checkout.js"
    s.onload = () => resolve()
    s.onerror = () => reject(new Error("Couldn’t load the payment window. Check your connection."))
    document.body.appendChild(s)
  })
}

declare global {
  interface Window {
    Cashfree?: (o: { mode: "sandbox" | "production" }) => { checkout: (o: { paymentSessionId: string; redirectTarget?: string }) => Promise<{ error?: { message?: string } }> }
  }
}

function loadCashfree(): Promise<void> {
  if (window.Cashfree) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const s = document.createElement("script")
    s.src = "https://sdk.cashfree.com/js/v3/cashfree.js"
    s.onload = () => resolve()
    s.onerror = () => reject(new Error("Couldn’t load the payment window. Check your connection."))
    document.body.appendChild(s)
  })
}

interface UpiClaimRow {
  id: string
  amount: number
  utr: string
  status: "pending" | "confirmed" | "rejected"
  rejectReason: string | null
  createdAt: string
}
type FeeInvoice = InvoiceRow & { upiClaims?: UpiClaimRow[] }
interface FeesData {
  outstandingPaise: number
  invoices: FeeInvoice[]
  paymentOptions: {
    online: { provider: "razorpay" | "cashfree" | "mock" } | null
    upi: { id: string; name: string; note: string | null } | null
  }
}
interface Checkout {
  provider: "razorpay" | "cashfree" | "mock"
  orderId: string
  amount: number
  keyId?: string
  paymentSessionId?: string
  mode?: "sandbox" | "production"
  institute: string
}

const periodText = (p: string) => (/^\d{4}-\d{2}$/.test(p) ? monthLabel(p) : p)
const pendingClaims = (i: FeeInvoice) => (i.upiClaims ?? []).filter((c) => c.status === "pending").reduce((s, c) => s + c.amount, 0)

export function FeesPage() {
  const { toast, tenant, session } = useApp()
  const call = useTenantCall()
  const path = useMePath("/me/fees")
  const { data, error, loading, reload } = useTenantData<FeesData>(path)
  const { busy, error: payError, run } = useAction()
  const [upiFor, setUpiFor] = useState<FeeInvoice | null>(null)
  const open = (data?.invoices ?? []).filter(isOpen).sort((a, b) => a.dueDate.localeCompare(b.dueDate))
  const current = open[0]
  const options = data?.paymentOptions
  const payments = (data?.invoices ?? [])
    .flatMap((i) => (i.payments ?? []).map((p) => ({ ...p, invoice: i })))
    .sort((a, b) => b.paidAt.localeCompare(a.paidAt))
  const claims = (data?.invoices ?? [])
    .flatMap((i) => (i.upiClaims ?? []).map((c) => ({ ...c, invoice: i })))
    .filter((c) => c.status !== "confirmed")
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))

  /** After the gateway says "paid", the webhook records it: refresh a few times to show the receipt. */
  const pollForReceipt = () => {
    toast("Payment received. Updating your receipt…")
    let n = 0
    const t = window.setInterval(() => {
      void reload()
      if (++n >= 5) window.clearInterval(t)
    }, 2000)
  }

  const payOnline = (inv: FeeInvoice) =>
    run(async () => {
      const order = await call<Checkout>("POST", path.replace("/me/fees", `/me/fees/${inv.id}/pay`), undefined, newIdempotencyKey())
      if (order.provider === "mock") {
        toast("Test mode: no real payment is taken.")
        return
      }
      if (order.provider === "cashfree") {
        await loadCashfree()
        const r = await window.Cashfree!({ mode: order.mode ?? "production" }).checkout({ paymentSessionId: order.paymentSessionId!, redirectTarget: "_modal" })
        if (r.error) throw new Error(r.error.message ?? "Payment was not completed. No money was taken.")
        pollForReceipt()
        return
      }
      await loadRazorpay()
      const rzp = new window.Razorpay!({
        key: order.keyId!,
        order_id: order.orderId,
        amount: order.amount,
        currency: "INR",
        name: order.institute,
        description: `${periodText(inv.period)} fee`,
        prefill: { name: session?.name },
        theme: { color: tenant.color },
        handler: pollForReceipt,
      })
      rzp.on("payment.failed", () => toast("Payment failed. No money was taken. Please try again."))
      rzp.open()
    })

  const PayButtons = ({ inv, primary }: { inv: FeeInvoice; primary?: boolean }) => {
    const owed = inv.amount - inv.amountPaid - pendingClaims(inv)
    if (owed <= 0) return <Badge tone="brand">Waiting for confirmation</Badge>
    return (
      <span className="row-actions">
        {options?.online && (
          <Button variant={primary ? "primary" : "secondary"} icon="CreditCard" disabled={busy} onClick={() => payOnline(inv)}>
            {busy ? "Opening…" : primary ? `Pay ${inr(owed)} online` : "Pay online"}
          </Button>
        )}
        {options?.upi && (
          <Button variant={options.online || !primary ? "secondary" : "primary"} icon="QrCode" onClick={() => setUpiFor(inv)}>
            Pay by UPI
          </Button>
        )}
      </span>
    )
  }

  if (error) return <NoChild error={error} />
  return (
    <>
      <ChildSwitch />
      <PageHeader eyebrow="Payments" title="Fees" description="Your dues, how to pay, and every receipt." />
      {current ? (
        <div className="fees-hero">
          <div>
            <Badge tone={current.dueDate.slice(0, 10) < todayIST() ? "danger" : "warning"}>
              {current.dueDate.slice(0, 10) < todayIST() ? "Overdue" : "Payment due"}
            </Badge>
            <span>
              {periodText(current.period)}
              {current.batch ? ` · ${current.batch.name}` : ""}
            </span>
            <strong>{inr(current.amount - current.amountPaid)}</strong>
            <p>
              Due by {fmtDate(current.dueDate, { day: "numeric", month: "long", year: "numeric" })}
              {open.length > 1 ? ` · ${inr(data!.outstandingPaise)} outstanding in total` : ""}
            </p>
          </div>
          <div className="upi-block">
            <div>
              {options?.online || options?.upi ? (
                <>
                  <strong>Pay {tenant.name.split(" ")[0]} directly</strong>
                  <p>
                    {options.online
                      ? `Card, net banking or UPI through ${options.online.provider === "cashfree" ? "Cashfree" : options.online.provider === "razorpay" ? "Razorpay" : "a test gateway"}.`
                      : "Scan the UPI QR, pay, then send us the transaction ID."}
                  </p>
                  <PayButtons inv={current} primary />
                </>
              ) : (
                <>
                  <strong>Pay at the institute</strong>
                  <p>{tenant.name} accepts cash or UPI in person. Your receipt appears here once they record it.</p>
                </>
              )}
              {payError && <small className="field-error">{payError}</small>}
            </div>
          </div>
        </div>
      ) : (
        !loading && <EmptyState icon="CircleCheck" title="You’re all paid up" text="No fees are due right now." />
      )}

      {claims.length > 0 && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>UPI payments you reported</h2>
              <p>{tenant.name.split(" ")[0]} checks each one against their bank account.</p>
            </div>
          </div>
          <div className="claim-list">
            {claims.map((c) => (
              <div key={c.id} className={`claim claim-${c.status}`}>
                <span>
                  <strong>{inr(c.amount)}</strong>
                  <small>
                    {periodText(c.invoice.period)} · UTR {c.utr} · {fmtDate(c.createdAt)}
                  </small>
                </span>
                {c.status === "pending" ? (
                  <Badge tone="brand">Waiting for confirmation</Badge>
                ) : (
                  <span>
                    <Badge tone="danger">Not received</Badge>
                    {c.rejectReason && <small className="field-error">“{c.rejectReason}”</small>}
                  </span>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {open.length > 1 && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>Other dues</h2>
            </div>
          </div>
          <div className="data-table fee-table">
            {open.slice(1).map((i) => (
              <div className="table-row" key={i.id}>
                <span>
                  <strong>{periodText(i.period)}</strong>
                </span>
                <span>{i.batch?.name ?? ""}</span>
                <span>Due {fmtDate(i.dueDate)}</span>
                <span>{inr(i.amount - i.amountPaid)}</span>
                <span>
                  <Badge tone="warning">{i.status === "partial" ? "Partly paid" : "Due"}</Badge>
                </span>
                <PayButtons inv={i} />
              </div>
            ))}
          </div>
        </section>
      )}
      <section className="panel">
        <div className="panel-header">
          <div>
            <h2>Payment history</h2>
            <p>Every payment gets a receipt number</p>
          </div>
        </div>
        <Loadable loading={loading} error={null} empty={!loading && payments.length === 0} emptyIcon="ReceiptText" emptyTitle="No payments yet" emptyText="Payments you make will appear here.">
          <div className="data-table fee-table">
            <div className="table-row table-head">
              <span>Month</span>
              <span>Course</span>
              <span>Paid on</span>
              <span>Amount</span>
              <span>Method</span>
              <span>Receipt</span>
            </div>
            {payments.map((p) => (
              <div className="table-row" key={p.id}>
                <span>
                  <strong>{periodText(p.invoice.period)}</strong>
                </span>
                <span>{p.invoice.batch?.name ?? ""}</span>
                <span>{fmtDate(p.paidAt)}</span>
                <span>{inr(p.amount)}</span>
                <span>
                  <Badge tone="success">{p.method.toUpperCase()}</Badge>
                </span>
                <span className="inline-note">{p.receiptNo}</span>
              </div>
            ))}
          </div>
        </Loadable>
      </section>
      {upiFor && options?.upi && (
        <UpiPayDrawer
          invoice={upiFor}
          upi={options.upi}
          maxPaise={upiFor.amount - upiFor.amountPaid - pendingClaims(upiFor)}
          claimPath={path.replace("/me/fees", `/me/fees/${upiFor.id}/upi-claim`)}
          onClose={() => setUpiFor(null)}
          onDone={() => {
            setUpiFor(null)
            void reload()
          }}
        />
      )}
    </>
  )
}

/** Scan / tap to pay by UPI, then report the 12-digit transaction ID. */
function UpiPayDrawer({
  invoice,
  upi,
  maxPaise,
  claimPath,
  onClose,
  onDone,
}: {
  invoice: FeeInvoice
  upi: { id: string; name: string; note: string | null }
  maxPaise: number
  claimPath: string
  onClose: () => void
  onDone: () => void
}) {
  const call = useTenantCall()
  const { toast } = useApp()
  const { busy, error, run } = useAction()
  const [rupees, setRupees] = useState(String(Math.round(maxPaise / 100)))
  const [utr, setUtr] = useState("")
  const amountPaise = Math.round(Number(rupees || 0) * 100)
  const link = upiLink({ id: upi.id, name: upi.name, amountPaise: amountPaise > 0 ? amountPaise : undefined, note: `${periodText(invoice.period)} fee` })
  const onPhone = /Android|iPhone|iPad/i.test(navigator.userAgent)
  return (
    <Drawer
      title="Pay by UPI"
      subtitle={`${periodText(invoice.period)} fee · paid straight to ${upi.name}`}
      onClose={onClose}
      busy={busy}
      error={error}
      submitLabel="I have paid, send for confirmation"
      onSubmit={() =>
        run(async () => {
          const clean = utr.replace(/\s+/g, "")
          if (!/^\d{12}$/.test(clean)) throw new Error("Enter the 12-digit UPI transaction ID (UTR) from your payment app")
          if (amountPaise <= 0 || amountPaise > maxPaise) throw new Error(`Enter an amount up to ${inr(maxPaise)}`)
          await call("POST", claimPath, { amount: amountPaise, utr: clean })
          toast("Sent. You’ll see it in your receipts once confirmed.")
          onDone()
        })
      }
    >
      <ol className="upi-steps">
        <li>
          <strong>Pay {amountPaise > 0 ? inr(amountPaise) : ""}</strong>
          <div className="upi-pay">
            <UpiQr link={link} size={170} />
            <div>
              <small>UPI ID</small>
              <code className="upi-id">{upi.id}</code>
              <small>Name: {upi.name}</small>
              {onPhone && (
                <a className="btn btn-primary" href={link}>
                  Open UPI app
                </a>
              )}
            </div>
          </div>
          {upi.note && <p className="inline-note">{upi.note}</p>}
          <label>
            Amount (₹)
            <input type="number" inputMode="decimal" min={1} max={Math.round(maxPaise / 100)} value={rupees} onChange={(e) => setRupees(e.target.value)} />
          </label>
        </li>
        <li>
          <strong>Enter the transaction ID</strong>
          <p className="inline-note">After paying, open the payment in your UPI app and copy the 12-digit UPI transaction ID (UTR or Ref No.).</p>
          <label>
            UPI transaction ID
            <input inputMode="numeric" maxLength={14} placeholder="e.g. 412356789012" value={utr} onChange={(e) => setUtr(e.target.value.replace(/[^\d ]/g, ""))} />
          </label>
        </li>
      </ol>
    </Drawer>
  )
}

// ═════════════════════════════════════════════════════════════════════════
export function TestsPage() {
  const { data, error, loading } = useTenantData<{ items: TestRow[] }>(useMePath("/me/tests"))
  const [batch, setBatch] = useState("")
  const all = data?.items ?? []
  const items = all.filter((t) => !batch || t.batch.name === batch)
  const done = items.filter((t) => t.myMarks != null)
  const upcoming = items.filter((t) => t.date.slice(0, 10) > todayIST()).length
  const scores = done.map((t) => pct(t.myMarks!, t.maxMarks))
  const avg = scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null
  const best = done.reduce<TestRow | null>((b, t) => (!b || pct(t.myMarks!, t.maxMarks) > pct(b.myMarks!, b.maxMarks) ? t : b), null)
  const batchNames = [...new Set(all.map((t) => t.batch.name))]

  if (error) return <NoChild error={error} />
  return (
    <>
      <ChildSwitch />
      <PageHeader
        eyebrow="Performance"
        title="Tests & progress"
        description="Track your scores and see where you’re improving."
        action={
          batchNames.length > 1 ? (
            <select className="control" value={batch} onChange={(e) => setBatch(e.target.value)}>
              <option value="">All batches</option>
              {batchNames.map((b) => (
                <option key={b}>{b}</option>
              ))}
            </select>
          ) : undefined
        }
      />
      <div className="quick-stats">
        <StatCard label="Average score" value={avg != null ? `${avg}%` : "–"} detail={`${done.length} tests marked`} icon="TrendingUp" tone="success" />
        <StatCard label="Tests" value={String(items.length)} detail={upcoming ? `${upcoming} upcoming` : "None upcoming"} icon="ClipboardCheck" tone="brand" />
        <StatCard label="Best result" value={best ? `${pct(best.myMarks!, best.maxMarks)}%` : "–"} detail={best?.title ?? "No results yet"} icon="Award" tone="warning" />
      </div>
      <section className="panel progress-panel">
        <div className="panel-header">
          <div>
            <h2>Score trend</h2>
            <p>Monthly average (%)</p>
          </div>
        </div>
        <div className="chart-wrap large">
          <ScoreChart data={monthlyAverages(items)} id="testFill" height={280} />
        </div>
      </section>
      <section className="panel">
        <div className="panel-header">
          <div>
            <h2>Results</h2>
            <p>Marks, class average and teacher feedback</p>
          </div>
        </div>
        <Loadable loading={loading} error={null} empty={!loading && items.length === 0} emptyIcon="ClipboardCheck" emptyTitle="No tests yet" emptyText="Your tests will appear here.">
          <div className="result-list">
            {items.map((t) => {
              const p = t.myMarks != null ? pct(t.myMarks, t.maxMarks) : null
              return (
                <div key={t.id}>
                  <span className="score-bubble">{p != null ? `${p}%` : "–"}</span>
                  <div>
                    <strong>{t.title}</strong>
                    <small>
                      {fmtDate(t.date)} · {t.batch.name}
                      {t.classAverage != null ? ` · Class avg ${Math.round((Number(t.classAverage) / t.maxMarks) * 100)}%` : ""}
                    </small>
                  </div>
                  <span>
                    <small>MARKS</small>
                    <strong>{t.myMarks != null ? `${Number(t.myMarks)} / ${t.maxMarks}` : t.date.slice(0, 10) > todayIST() ? "Upcoming" : "Not marked"}</strong>
                  </span>
                  <Badge tone={p == null ? "neutral" : p >= 75 ? "success" : p >= 40 ? "warning" : "danger"}>{t.remark || (p != null ? grade(p) : "Pending")}</Badge>
                  <span />
                </div>
              )
            })}
          </div>
        </Loadable>
      </section>
    </>
  )
}

// ═════════════════════════════════════════════════════════════════════════
export function MaterialsPage() {
  const { data, error, loading } = useTenantData<{ items: MaterialRow[] }>(useMePath("/me/materials"))
  const [type, setType] = useState("")
  const [search, setSearch] = useState("")
  const all = data?.items ?? []
  const types = [...new Set(all.map((m) => m.type))]
  const shown = all.filter((m) => (!type || m.type === type) && m.title.toLowerCase().includes(search.toLowerCase()))

  if (error) return <NoChild error={error} />
  return (
    <>
      <ChildSwitch />
      <PageHeader
        eyebrow="Study library"
        title="Materials"
        description="Your notes, homework and practice files in one place."
        action={
          <div className="search-box">
            <Icon name="Search" size={17} />
            <input placeholder="Search materials" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
        }
      />
      <div className="filter-row">
        <button className={!type ? "active" : ""} onClick={() => setType("")}>
          All files <span>{all.length}</span>
        </button>
        {types.map((t) => (
          <button key={t} className={type === t ? "active" : ""} onClick={() => setType(t)}>
            {t.toUpperCase()} <span>{all.filter((m) => m.type === t).length}</span>
          </button>
        ))}
      </div>
      <Loadable loading={loading} error={null} empty={!loading && shown.length === 0} emptyIcon="LibraryBig" emptyTitle={all.length ? "No matches" : "No materials yet"} emptyText="Your teacher’s notes and homework will appear here.">
        <div className="material-grid">
          {shown.map((m, i) => (
            <div className="material-card" key={m.id}>
              <div>
                <span className={`big-file-icon file-${i % 3}`}>
                  <Icon name={m.type === "link" ? "Link" : m.type === "video" ? "Video" : "FileText"} size={26} />
                </span>
                <Badge tone="neutral">{m.type.toUpperCase()}</Badge>
              </div>
              <h3>{m.title}</h3>
              <p>{m.batch?.name ?? "All students"}</p>
              <small>Added {fmtDate(m.createdAt)}</small>
              <OpenMaterial m={m} className="btn btn-secondary">
                {m.type === "link" ? "Open link" : "Open"} <Icon name={m.type === "link" ? "ExternalLink" : "Eye"} size={16} />
              </OpenMaterial>
            </div>
          ))}
        </div>
      </Loadable>
    </>
  )
}

// ═════════════════════════════════════════════════════════════════════════
export function NoticesPage() {
  const { tenant } = useApp()
  const { data, error, loading } = useTenantData<{ items: NoticeRow[] }>(useMePath("/me/notices"))
  const weekAgo = Date.now() - 3 * 86400000
  if (error) return <NoChild error={error} />
  return (
    <>
      <ChildSwitch />
      <PageHeader eyebrow="Updates" title="Notices" description={`Announcements and updates from ${tenant.name}.`} />
      <Loadable loading={loading} error={null} empty={!loading && data?.items.length === 0} emptyIcon="Bell" emptyTitle="No notices yet" emptyText="Announcements from your teacher will appear here.">
        <div className="notice-list">
          {data?.items.map((n) => {
            const fresh = new Date(n.createdAt).getTime() > weekAgo
            return (
              <article key={n.id} className={fresh ? "unread" : ""}>
                <span className="notice-date">
                  <strong>{fmtDay(n.createdAt)}</strong>
                  {fmtMon(n.createdAt)}
                </span>
                <div>
                  <Badge tone={n.batch ? "brand" : "warning"}>{n.batch?.name ?? "All students"}</Badge>
                  <h2>{n.title}</h2>
                  <p>{n.body}</p>
                  <small>
                    Posted by {tenant.name} · {fmtDate(n.createdAt)}
                  </small>
                </div>
                {fresh && <i className="unread-dot" />}
              </article>
            )
          })}
        </div>
      </Loadable>
    </>
  )
}

// ═════════════════════════════════════════════════════════════════════════
interface MeData {
  user: { id: string; name: string; email: string | null; phone: string; createdAt: string }
  membership: { id: string; role: string; status: string; rollNo: string | null; displayName: string | null; joinedAt: string | null } | null
  tenants: unknown[]
}

export function ProfilePage() {
  const { toast, session, tenant, login } = useApp()
  const isParent = session?.role === "parent"
  const me = useTenantData<MeData>("/auth/me")
  const children = useTenantData<{ items: ChildRow[] }>(isParent ? "/me/children" : null)
  const [f, setF] = useState({ name: "", email: "", password: "", current: "" })
  const { busy, error, run } = useAction()

  useEffect(() => {
    if (me.data) setF((x) => ({ ...x, name: me.data!.user.name, email: me.data!.user.email ?? "" }))
  }, [me.data])

  if (me.loading && !me.data) return <p className="loading-line">Loading…</p>
  if (me.error || !me.data) return <EmptyState icon="TriangleAlert" title="Couldn’t load your profile" text={me.error ?? ""} />
  const u = me.data.user
  const m = me.data.membership

  return (
    <>
      <PageHeader eyebrow="Account" title="Profile" description="Manage your personal information." />
      <div className="profile-layout">
        <section className="panel profile-card">
          <div className="profile-cover" />
          <Avatar initials={initialsOf(u.name || u.phone)} size="lg" />
          <h2>{m?.displayName || u.name}</h2>
          <p>
            {isParent ? "Parent account" : "Student"} · {tenant.title}
          </p>
          <Badge tone="success">Phone verified</Badge>
          <div>
            <span>
              <small>Joined</small>
              <strong>{m?.joinedAt ? fmtDate(m.joinedAt, { month: "long", year: "numeric" }) : "—"}</strong>
            </span>
            <span>
              <small>{isParent ? "Children" : "Roll no."}</small>
              <strong>{isParent ? `${children.data?.items.length ?? 0} linked` : (m?.rollNo ?? "—")}</strong>
            </span>
          </div>
        </section>
        <section className="panel form-panel">
          <div className="panel-header">
            <div>
              <h2>Personal details</h2>
              <p>Used for class and payment records</p>
            </div>
            <Button
              disabled={busy}
              onClick={() =>
                run(async () => {
                  await api("PATCH", "/me/profile", { name: f.name.trim(), email: f.email.trim() || null })
                  if (f.password) {
                    await api("POST", "/auth/password", { newPassword: f.password, currentPassword: f.current || undefined })
                    setF((x) => ({ ...x, password: "", current: "" }))
                  }
                  if (session) login(session.role, f.name.trim(), session.slug)
                  toast("Profile saved")
                  await me.reload()
                }).catch(() => undefined)
              }
            >
              {busy ? "Saving…" : "Save changes"}
            </Button>
          </div>
          {error && <small className="field-error">{error}</small>}
          <div className="form-grid">
            <label>
              Full name
              <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
            </label>
            <label>
              Phone number (sign-in)
              <input value={u.phone} disabled />
            </label>
            <label>
              Email address
              <input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
            </label>
            <label>
              Current password
              <input type="password" autoComplete="current-password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} />
            </label>
            <label>
              New password (optional)
              <input type="password" autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />
            </label>
          </div>
          {isParent && (
            <div className="linked-family">
              <div>
                <h3>Linked children</h3>
                <p>Your teacher links your account to your child.</p>
              </div>
              {(children.data?.items ?? []).map((c) => (
                <div key={c.id}>
                  <Avatar initials={initialsOf(c.name)} size="sm" color="#ffe8d9" />
                  <span>
                    <strong>{c.name}</strong>
                    <small>{c.membership ? tenant.title : "Not a student here"}</small>
                  </span>
                  <Badge tone={c.membership?.status === "active" ? "success" : "neutral"}>{c.membership?.status === "active" ? "Linked" : "—"}</Badge>
                </div>
              ))}
              {children.data?.items.length === 0 && <p className="inline-note">No children linked yet. Ask {tenant.name} to link you.</p>}
            </div>
          )}
        </section>
      </div>
    </>
  )
}

