/**
 * Teacher portal (/:slug/admin/*): every page reads and writes the real API
 * (/api/v1/t/<slug>/admin/*). No mock data.
 */
import { useEffect, useMemo, useState } from "react"
import { useParams } from "react-router"
import { Link, useNavigate, useTenantSlug } from "./tenant-router"
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts"
import { api, displayUrl, errorMessage, siteUrl } from "./api"
import { memberColor, memberContact, memberInitials, memberName, useMembers, useReview, type Member } from "./admin-api"
import { EmailSettingsPanel } from "./settings-email"
import { OpenMaterial } from "./material-link"
import { ACCEPT_IMAGES, ACCEPT_MATERIAL, uploadFile } from "./files"
import { PaymentsPanel, StoragePanel, UpiClaimsPanel } from "./settings-storage-payments"
import type { SiteContent } from "./data"
import {
  DAYS,
  DAY_LABEL,
  Drawer,
  Loadable,
  colorOf,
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
  scheduleText,
  thisMonth,
  timeAgo,
  to12h,
  toPaise,
  todayIST,
  todayKey,
  useAction,
  useTenantCall,
  useTenantData,
  type Paged,
  type Slot,
} from "./portal"
import {
  Avatar,
  Badge,
  Button,
  EmptyState,
  Icon,
  PageHeader,
  StatCard,
  useAdminAccess,
  useApp,
} from "./ui"

// ── API shapes ───────────────────────────────────────────────────────────
interface Batch {
  id: string
  name: string
  subject: string | null
  board: string | null
  description: string | null
  scheduleJson: Slot[] | null
  feeAmount: number
  feeCycle: "monthly" | "quarterly" | "yearly" | "one_time"
  capacity: number | null
  isPublic: boolean
  color: string | null
  status: "active" | "archived"
  studentCount?: number
}

interface Invoice {
  id: string
  amount: number
  amountPaid: number
  dueDate: string
  status: "due" | "partial" | "paid" | "waived"
  period: string
  batch: { id: string; name: string } | null
  membership: { id: string; rollNo: string | null; displayName: string | null; user: { name: string; phone: string } }
}

interface Test {
  id: string
  batchId: string
  title: string
  maxMarks: number
  date: string
  status: "active" | "archived"
  batch: { name: string }
  _count: { marks: number }
}

interface Material {
  id: string
  title: string
  type: string
  fileUrl: string | null
  fileId: string | null
  sizeBytes: number | null
  batchId: string | null
  createdAt: string
  batch: { name: string } | null
}

interface Notice {
  id: string
  title: string
  body: string
  batchId: string | null
  createdAt: string
  batch: { name: string } | null
  creator: { name: string }
}

const cycleLabel: Record<Batch["feeCycle"], string> = { monthly: "/mo", quarterly: "/quarter", yearly: "/year", one_time: " one-time" }
const isOverdue = (i: Invoice) => (i.status === "due" || i.status === "partial") && i.dueDate.slice(0, 10) < todayIST()

/** Active batches the signed-in member works with (all of them for the owner). */
function useActiveBatches() {
  return useTenantData<Paged<Batch>>("/admin/batches?status=active&limit=100&scope=mine")
}

// ═════════════════════════════════════════════════════════════════════════
// Dashboard
// ═════════════════════════════════════════════════════════════════════════
interface Dashboard {
  counts: { activeStudents: number; pendingRequests: number; activeBatches: number }
  todayAttendance: { date: string; marked: number; present?: number; late?: number; absent?: number; percentage: number | null }
  /** null when the viewer can't see fees */
  feesDue: { invoices: number; outstandingPaise: number } | null
  incomeThisMonth: { month: string; paise: number; payments: number } | null
  incomeByMonth: { month: string; paise: number }[]
  thisMonthFees: { month: string; billedPaise: number; collectedPaise: number; paid: number; pending: number; overdue: number } | null
}

export function AdminDashboard() {
  const { toast } = useApp()
  const { can } = useAdminAccess()
  const people = can("students.view", "students.manage")
  const money = can("fees.manage")
  const dash = useTenantData<Dashboard>("/admin/dashboard")
  const batches = useActiveBatches()
  const pendingStudents = useMembers({ status: "pending", role: "student", limit: 5 }, people)
  const pendingParents = useMembers({ status: "pending", role: "parent", limit: 5 }, people)
  const review = useReview()
  const [approving, setApproving] = useState<Member | null>(null)
  const pending: Member[] = [...(pendingStudents.data?.items ?? []), ...(pendingParents.data?.items ?? [])]
  const pendingTotal = (pendingStudents.data?.total ?? 0) + (pendingParents.data?.total ?? 0)
  const reviewRequest = async (m: Member, approved: boolean) => {
    try {
      await review(m.id, approved)
      toast(`${memberName(m)} ${approved ? "approved" : "declined"}`)
    } catch (e) {
      toast(errorMessage(e))
    }
    void pendingStudents.reload()
    void pendingParents.reload()
    void dash.reload()
  }

  const d = dash.data
  const day = todayKey()
  const now = nowHHMM()
  const todaysClasses = (batches.data?.items ?? [])
    .flatMap((b) => (b.scheduleJson ?? []).filter((s) => s.day === day).map((s) => ({ b, s })))
    .sort((a, b) => a.s.start.localeCompare(b.s.start))
  const income = (d?.incomeByMonth ?? []).map((x) => ({ m: monthLabel(x.month).slice(0, 3), v: Math.round(x.paise / 100) }))
  const f = d?.thisMonthFees
  const pct = f && f.billedPaise ? Math.round((f.collectedPaise / f.billedPaise) * 100) : 0

  return (
    <>
      <PageHeader
        eyebrow="Workspace overview"
        title="Your coaching, at a glance."
        description="Track today’s classes, students and collections."
        action={
          can("students.manage") ? (
            <Link to="/admin/students?add=1" className="btn btn-primary">
              Add student <Icon name="Plus" size={16} />
            </Link>
          ) : can("exams.manage") ? (
            <Link to="/admin/exams" className="btn btn-primary">
              Online exams <Icon name="FileQuestion" size={16} />
            </Link>
          ) : can("questions.manage") ? (
            <Link to="/admin/question-bank" className="btn btn-primary">
              Question bank <Icon name="Library" size={16} />
            </Link>
          ) : undefined
        }
      />
      {dash.error && <EmptyState icon="TriangleAlert" title="Couldn’t load the dashboard" text={dash.error} />}
      <div className="quick-stats admin-stats">
        <StatCard
          label="Active students"
          value={String(d?.counts.activeStudents ?? "–")}
          detail={`${d?.counts.activeBatches ?? 0} active batches`}
          icon="Users"
          tone="brand"
        />
        <StatCard
          label="Today’s attendance"
          value={d?.todayAttendance.percentage != null ? `${d.todayAttendance.percentage}%` : "–"}
          detail={d?.todayAttendance.marked ? `${d.todayAttendance.marked} marked today` : "Not marked yet"}
          icon="CalendarCheck"
          tone="success"
        />
        {money && (
          <>
            <StatCard
              label="Fees due"
              value={inr(d?.feesDue?.outstandingPaise)}
              detail={`${d?.feesDue?.invoices ?? 0} open invoices`}
              icon="WalletCards"
              tone="warning"
            />
            <StatCard
              label={`${d?.incomeThisMonth ? monthLabel(d.incomeThisMonth.month).split(" ")[0] : "This month’s"} income`}
              value={inr(d?.incomeThisMonth?.paise)}
              detail={`${d?.incomeThisMonth?.payments ?? 0} payments`}
              icon="TrendingUp"
              tone="info"
            />
          </>
        )}
      </div>
      <div className="dashboard-grid admin-dashboard-grid">
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>Today’s classes</h2>
              <p>{longToday()}</p>
            </div>
            <Link to="/admin/batches">All batches</Link>
          </div>
          <div className="class-list">
            {todaysClasses.map(({ b, s }, i) => {
              const done = s.end <= now
              const live = s.start <= now && now < s.end
              return (
                <div key={`${b.id}-${s.start}`}>
                  <span className={`class-time tone-${i % 3}`}>{to12h(s.start)}</span>
                  <div>
                    <strong>{b.name}</strong>
                    <small>
                      {b.subject ?? "Class"} · {b.studentCount ?? 0} students
                    </small>
                  </div>
                  <Badge tone={live ? "success" : done ? "neutral" : "brand"}>{live ? "In progress" : done ? "Done" : "Scheduled"}</Badge>
                  <Link to={`/admin/attendance?batchId=${b.id}`} aria-label="Mark attendance">
                    <Icon name="ChevronRight" />
                  </Link>
                </div>
              )
            })}
            {!batches.loading && todaysClasses.length === 0 && (
              <EmptyState icon="CalendarX2" title="No classes today" text="Add a weekly schedule to your batches to see them here." />
            )}
          </div>
        </section>
        {money && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>Monthly income</h2>
              <p>Fee collections, last 6 months (₹)</p>
            </div>
          </div>
          <div className="chart-wrap">
            <ResponsiveContainer width="100%" height={230}>
              <AreaChart data={income}>
                <defs>
                  <linearGradient id="incomeFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="var(--brand)" stopOpacity={0.22} />
                    <stop offset="95%" stopColor="var(--brand)" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid vertical={false} stroke="#edf1f6" />
                <XAxis dataKey="m" axisLine={false} tickLine={false} />
                <YAxis axisLine={false} tickLine={false} />
                <Tooltip formatter={(v) => `₹${Number(v).toLocaleString("en-IN")}`} />
                <Area type="monotone" dataKey="v" stroke="var(--brand)" strokeWidth={3} fill="url(#incomeFill)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </section>
        )}
      </div>
      <div className="dashboard-grid">
        {people && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>Pending approvals</h2>
              <p>
                {pendingTotal} {pendingTotal === 1 ? "person" : "people"} requested to join
              </p>
            </div>
            <Link to="/admin/students">Review all</Link>
          </div>
          <div className="approval-list">
            {pending.map((m) => (
              <div key={m.id}>
                <Avatar initials={memberInitials(m)} color={memberColor(m)} />
                <div>
                  <strong>{memberName(m)}</strong>
                  <small>
                    {m.role === "parent" ? "Parent" : "Student"} · {memberContact(m)} · {timeAgo(m.createdAt)}
                    {m.requestedBatch ? ` · wants ${m.requestedBatch.name}` : ""}
                  </small>
                  {m.joinNote && <small className="inline-note">“{m.joinNote}”</small>}
                </div>
                <button
                  className="icon-button success"
                  aria-label={`Approve ${memberName(m)}`}
                  onClick={() => (m.role === "student" ? setApproving(m) : reviewRequest(m, true))}
                >
                  <Icon name="Check" />
                </button>
                <button className="icon-button" aria-label={`Decline ${memberName(m)}`} onClick={() => reviewRequest(m, false)}>
                  <Icon name="X" />
                </button>
              </div>
            ))}
            {pending.length === 0 && <EmptyState icon="UserCheck" title="All caught up" text="There are no pending requests." />}
          </div>
          {approving && (
            <ApproveDrawer
              member={approving}
              onClose={() => setApproving(null)}
              onDone={() => {
                setApproving(null)
                void pendingStudents.reload()
                void dash.reload()
              }}
            />
          )}
        </section>
        )}
        {money && (
        <section className="panel dues-panel">
          <div className="panel-header">
            <div>
              <h2>Fees needing attention</h2>
              <p>{f ? `${monthLabel(f.month)} collection progress` : "Collection progress"}</p>
            </div>
            <Link to="/admin/fees">Open tracker</Link>
          </div>
          {f && f.billedPaise > 0 ? (
            <>
              <div className="collection-progress">
                <div>
                  <strong>{inr(f.collectedPaise)}</strong>
                  <span>of {inr(f.billedPaise)} collected</span>
                </div>
                <span>{pct}%</span>
                <i>
                  <b style={{ width: `${pct}%` }} />
                </i>
              </div>
              <div className="due-summary">
                <span>
                  <i className="success-dot" />
                  {f.paid} paid
                </span>
                <span>
                  <i className="warning-dot" />
                  {f.pending} pending
                </span>
                <span>
                  <i className="danger-dot" />
                  {f.overdue} overdue
                </span>
              </div>
            </>
          ) : (
            <EmptyState icon="ReceiptText" title="No invoices this month" text="Generate this month’s invoices from the fee tracker." />
          )}
        </section>
        )}
      </div>
    </>
  )
}

// ═════════════════════════════════════════════════════════════════════════
// Students
// ═════════════════════════════════════════════════════════════════════════
/** Pick batches (checkboxes). */
function BatchPicker({ value, onChange, requestedId }: { value: string[]; onChange: (ids: string[]) => void; requestedId?: string | null }) {
  const batches = useActiveBatches()
  return (
    <div className="pick-list">
      {(batches.data?.items ?? []).map((b) => {
        const full = b.capacity != null && (b.studentCount ?? 0) >= b.capacity && !value.includes(b.id)
        return (
          <label key={b.id}>
            <input
              type="checkbox"
              checked={value.includes(b.id)}
              onChange={(e) => onChange(e.target.checked ? [...value, b.id] : value.filter((x) => x !== b.id))}
            />
            {b.name}
            <span className="inline-note">
              {b.id === requestedId ? " · requested" : ""}
              {b.capacity != null ? ` · ${b.studentCount ?? 0}/${b.capacity}` : ""}
              {full ? " · full" : ""}
            </span>
          </label>
        )
      })}
      {batches.data?.items.length === 0 && <span className="inline-note">No batches yet. Create one under Batches.</span>}
    </div>
  )
}

/** Approve a join request, choosing the batch(es). Defaults to what the student asked for. */
function ApproveDrawer({ member, onClose, onDone }: { member: Member; onClose: () => void; onDone: () => void }) {
  const review = useReview()
  const { toast } = useApp()
  const { busy, error, run } = useAction()
  const [batchIds, setBatchIds] = useState<string[]>(member.requestedBatch ? [member.requestedBatch.id] : [])
  return (
    <Drawer
      title={`Approve ${memberName(member)}`}
      subtitle={`${memberContact(member)} · requested ${timeAgo(member.createdAt)}`}
      onClose={onClose}
      busy={busy}
      error={error}
      submitLabel="Approve"
      onSubmit={() =>
        run(async () => {
          const r = await review(member.id, true, batchIds)
          toast(r.warning ? `${memberName(member)} approved — ${r.warning}` : `${memberName(member)} approved`)
          onDone()
        })
      }
    >
      <label>
        Preferred batch
        <input value={member.requestedBatch?.name ?? "No preference"} disabled />
      </label>
      {member.joinNote && (
        <label>
          Note from student
          <textarea rows={3} value={member.joinNote} disabled />
        </label>
      )}
      <label>
        Put in batch
        <BatchPicker value={batchIds} onChange={setBatchIds} requestedId={member.requestedBatch?.id} />
      </label>
      <p className="inline-note">You can change the batch any time from the student’s profile.</p>
    </Drawer>
  )
}

/** Change an active student's batches. */
function ChangeBatchesDrawer({
  membershipId,
  name,
  current,
  onClose,
  onDone,
}: {
  membershipId: string
  name: string
  current: string[]
  onClose: () => void
  onDone: () => void
}) {
  const call = useTenantCall()
  const { toast } = useApp()
  const { busy, error, run } = useAction()
  const [batchIds, setBatchIds] = useState<string[]>(current)
  return (
    <Drawer
      title={`Batches for ${name}`}
      subtitle="Removing a batch keeps the student’s past attendance and marks."
      onClose={onClose}
      busy={busy}
      error={error}
      submitLabel="Save batches"
      onSubmit={() =>
        run(async () => {
          await call("PUT", `/admin/students/${membershipId}/batches`, { batchIds })
          toast("Batches updated")
          onDone()
        })
      }
    >
      <BatchPicker value={batchIds} onChange={setBatchIds} />
    </Drawer>
  )
}

function AddStudentDrawer({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const call = useTenantCall()
  const { toast } = useApp()
  const batches = useActiveBatches()
  const { busy, error, run } = useAction()
  const [f, setF] = useState({ name: "", email: "", phone: "", rollNo: "", parentName: "", parentEmail: "", parentPhone: "" })
  const [batchIds, setBatchIds] = useState<string[]>([])
  const set = (k: keyof typeof f, v: string) => setF((x) => ({ ...x, [k]: v }))
  return (
    <Drawer
      title="Add student"
      subtitle="The student signs in on your page with this email (a code is emailed to them)."
      onClose={onClose}
      busy={busy}
      error={error}
      submitLabel="Add student"
      onSubmit={() =>
        run(async () => {
          await call("POST", "/admin/students", {
            name: f.name.trim(),
            email: f.email.trim(),
            phone: f.phone.trim() || undefined,
            rollNo: f.rollNo.trim() || undefined,
            batchIds,
            parentEmail: f.parentEmail.trim() || undefined,
            parentPhone: f.parentPhone.trim() || undefined,
            parentName: f.parentName.trim() || undefined,
          })
          toast(`${f.name} added`)
          onDone()
        })
      }
    >
      <label>
        Full name
        <input required value={f.name} onChange={(e) => set("name", e.target.value)} />
      </label>
      <label>
        Student’s email (used to sign in)
        <input required type="email" placeholder="student@example.com" value={f.email} onChange={(e) => set("email", e.target.value)} />
      </label>
      <div className="two-col">
        <label>
          Contact number (optional)
          <input inputMode="numeric" placeholder="98765 43210" value={f.phone} onChange={(e) => set("phone", e.target.value)} />
        </label>
        <label>
          Roll no. (optional)
          <input value={f.rollNo} onChange={(e) => set("rollNo", e.target.value)} />
        </label>
      </div>
      <label>
        Batches
        <div className="pick-list">
          {(batches.data?.items ?? []).map((b) => (
            <label key={b.id}>
              <input
                type="checkbox"
                checked={batchIds.includes(b.id)}
                onChange={(e) => setBatchIds((ids) => (e.target.checked ? [...ids, b.id] : ids.filter((x) => x !== b.id)))}
              />
              {b.name}
            </label>
          ))}
          {batches.data?.items.length === 0 && <span className="inline-note">Create a batch first to enrol students.</span>}
        </div>
      </label>
      <div className="two-col">
        <label>
          Parent name (optional)
          <input value={f.parentName} onChange={(e) => set("parentName", e.target.value)} />
        </label>
        <label>
          Parent email (optional, to give them access)
          <input type="email" value={f.parentEmail} onChange={(e) => set("parentEmail", e.target.value)} />
        </label>
      </div>
      <label>
        Parent contact number (optional)
        <input inputMode="numeric" value={f.parentPhone} onChange={(e) => set("parentPhone", e.target.value)} />
      </label>
    </Drawer>
  )
}

export function AdminStudents() {
  const { toast } = useApp()
  const [search, setSearch] = useState("")
  const [status, setStatus] = useState<"" | "active" | "pending" | "blocked">("")
  const [batchId, setBatchId] = useState("")
  const [page, setPage] = useState(1)
  const [adding, setAdding] = useState(() => new URLSearchParams(window.location.search).get("add") === "1")
  const list = useMembers({ search: search.trim(), status: status || undefined, batchId: batchId || undefined, page })
  const review = useReview()
  const active = useMembers({ status: "active", limit: 1 })
  const batches = useActiveBatches()
  const [approving, setApproving] = useState<Member | null>(null)
  const [moving, setMoving] = useState<Member | null>(null)

  const act = async (m: Member, approve: boolean) => {
    try {
      await review(m.id, approve)
      toast(`${memberName(m)} ${approve ? "approved" : "declined"}`)
      void list.reload()
      void active.reload()
    } catch (e) {
      toast(errorMessage(e))
    }
  }

  return (
    <>
      <PageHeader
        eyebrow="People"
        title="Students"
        description={`${active.data?.total ?? 0} active students across ${batches.data?.total ?? 0} batches.`}
        action={
          <Button icon="UserPlus" onClick={() => setAdding(true)}>
            Add student
          </Button>
        }
      />
      <div className="toolbar">
        <div className="search-box">
          <Icon name="Search" size={17} />
          <input
            placeholder="Search by name, phone or roll no."
            value={search}
            onChange={(e) => {
              setSearch(e.target.value)
              setPage(1)
            }}
          />
        </div>
        <select className="control" value={batchId} onChange={(e) => { setBatchId(e.target.value); setPage(1) }}>
          <option value="">All batches</option>
          {(batches.data?.items ?? []).map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
        <select
          className="control"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as typeof status)
            setPage(1)
          }}
        >
          <option value="">Active & pending</option>
          <option value="pending">Pending approval</option>
          <option value="active">Active</option>
          <option value="blocked">Blocked</option>
        </select>
      </div>
      <section className="panel table-panel">
        <div className="data-table student-table">
          <div className="table-row table-head">
            <span>Student</span>
            <span>Batch</span>
            <span>Status</span>
            <span>Requested</span>
            <span></span>
          </div>
          {list.data?.items.map((m) => (
            <div className="table-row" key={m.id}>
              <span className="student-cell">
                <Avatar initials={memberInitials(m)} color={memberColor(m)} />
                <span>
                  <strong>{memberName(m)}</strong>
                  <small>
                    {memberContact(m)}
                    {m.rollNo ? ` · Roll ${m.rollNo}` : ""}
                  </small>
                  {m.status === "pending" && m.joinNote && <small className="inline-note">“{m.joinNote}”</small>}
                </span>
              </span>
              <span>
                {m.status === "pending"
                  ? m.requestedBatch
                    ? `Wants: ${m.requestedBatch.name}`
                    : "No preference"
                  : m.batches.map((b) => b.name).join(", ") || "—"}
              </span>
              <span>
                <Badge tone={m.status === "active" ? "success" : m.status === "pending" ? "warning" : "neutral"}>
                  {m.status === "pending" ? "Pending" : m.status === "active" ? "Active" : "Blocked"}
                </Badge>
              </span>
              <span>{fmtDate(m.createdAt, { day: "numeric", month: "short" })}</span>
              <span className="row-actions">
                {m.status === "pending" ? (
                  <>
                    <button
                      className="icon-button success"
                      aria-label={`Approve ${memberName(m)}`}
                      onClick={() => (m.role === "student" ? setApproving(m) : act(m, true))}
                    >
                      <Icon name="Check" />
                    </button>
                    <button className="icon-button" aria-label={`Decline ${memberName(m)}`} onClick={() => act(m, false)}>
                      <Icon name="X" />
                    </button>
                  </>
                ) : (
                  <>
                    {m.status === "active" && (
                      <Button variant="ghost" icon="Layers3" onClick={() => setMoving(m)}>
                        Batch
                      </Button>
                    )}
                    <Link to={`/admin/students/${m.id}`} aria-label="Open profile">
                      <Icon name="ChevronRight" size={18} />
                    </Link>
                  </>
                )}
              </span>
            </div>
          ))}
          {!list.loading && list.data?.items.length === 0 && (
            <EmptyState
              icon="Users"
              title={search || status || batchId ? "No matching students" : "No students yet"}
              text="Add students yourself, or share your website link so they can register."
            />
          )}
          {list.error && <EmptyState icon="TriangleAlert" title="Couldn’t load students" text={list.error} />}
        </div>
      </section>
      {list.data && list.data.totalPages > 1 && (
        <div className="pagination">
          <span>
            Showing {(list.data.page - 1) * list.data.limit + 1}–{Math.min(list.data.page * list.data.limit, list.data.total)} of {list.data.total}
          </span>
          <div>
            <button disabled={page <= 1} onClick={() => setPage(page - 1)}>
              <Icon name="ChevronLeft" />
            </button>
            <button className="active">{page}</button>
            <button disabled={page >= list.data.totalPages} onClick={() => setPage(page + 1)}>
              <Icon name="ChevronRight" />
            </button>
          </div>
        </div>
      )}
      {approving && (
        <ApproveDrawer
          member={approving}
          onClose={() => setApproving(null)}
          onDone={() => {
            setApproving(null)
            void list.reload()
            void active.reload()
          }}
        />
      )}
      {moving && (
        <ChangeBatchesDrawer
          membershipId={moving.id}
          name={memberName(moving)}
          current={moving.batches.map((b) => b.id)}
          onClose={() => setMoving(null)}
          onDone={() => {
            setMoving(null)
            void list.reload()
          }}
        />
      )}
      {adding && (
        <AddStudentDrawer
          onClose={() => setAdding(false)}
          onDone={() => {
            setAdding(false)
            void list.reload()
            void active.reload()
          }}
        />
      )}
    </>
  )
}

interface StudentDetail {
  membership: { id: string; status: string; role: string; rollNo: string | null; displayName: string | null; joinedAt: string | null; createdAt: string; joinNote: string | null }
  user: { id: string; name: string; phone: string; avatarUrl: string | null } | null
  batches: { batchId: string; leftAt: string | null; joinedAt: string; batch: { id: string; name: string; subject: string | null } }[]
  attendanceLast30Days: Record<string, number>
  invoices: { id: string; amount: number; amountPaid: number; status: string; period: string; dueDate: string; payments: { id: string; amount: number; paidAt: string; method: string; receiptNo: string }[] }[]
  marks: { id: string; marks: string | number; remark: string | null; test: { title: string; maxMarks: number; date: string } }[]
  guardians: { membershipId: string; status: string; id: string; name: string; phone: string | null; email: string | null }[]
}

export function StudentProfileAdmin() {
  const { id } = useParams()
  const call = useTenantCall()
  const navigate = useNavigate()
  const { toast } = useApp()
  const { data, error, loading, reload } = useTenantData<StudentDetail>(`/admin/students/${id}`)
  const [editing, setEditing] = useState(false)
  const [linking, setLinking] = useState(false)
  const [moving, setMoving] = useState(false)
  const { busy, error: actError, run } = useAction()
  const [form, setForm] = useState({ displayName: "", rollNo: "" })
  const [parent, setParent] = useState({ name: "", email: "", phone: "" })

  useEffect(() => {
    if (data) setForm({ displayName: data.membership.displayName ?? data.user?.name ?? "", rollNo: data.membership.rollNo ?? "" })
  }, [data])

  if (loading && !data) return <p className="loading-line">Loading…</p>
  if (error || !data) return <EmptyState icon="TriangleAlert" title="Student not found" text={error ?? ""} />

  const name = data.membership.displayName || data.user?.name || "Student"
  const att = data.attendanceLast30Days
  const attTotal = (att.present ?? 0) + (att.absent ?? 0) + (att.late ?? 0)
  const attPct = attTotal ? Math.round((((att.present ?? 0) + (att.late ?? 0)) / attTotal) * 100) : null
  const outstanding = data.invoices.filter((i) => i.status === "due" || i.status === "partial").reduce((s, i) => s + i.amount - i.amountPaid, 0)
  const scored = data.marks.map((m) => (Number(m.marks) / m.test.maxMarks) * 100)
  const avg = scored.length ? Math.round(scored.reduce((a, b) => a + b, 0) / scored.length) : null
  const activeBatches = data.batches.filter((b) => !b.leftAt)

  const timeline = [
    ...data.marks.map((m) => ({ at: m.test.date, text: `Scored ${Number(m.marks)}/${m.test.maxMarks} in ${m.test.title}` })),
    ...data.invoices.flatMap((i) => i.payments.map((p) => ({ at: p.paidAt, text: `Paid ${inr(p.amount)} · ${monthLabel(i.period.slice(0, 7))}` }))),
  ]
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 6)

  return (
    <>
      <div className="back-row">
        <Link to="/admin/students">
          <Icon name="ArrowLeft" />
          Back to students
        </Link>
      </div>
      <div className="student-profile-head">
        <Avatar initials={initialsOf(name)} color={colorOf(data.membership.id)} size="lg" />
        <div>
          <Badge tone={data.membership.status === "active" ? "success" : "warning"}>
            {data.membership.status === "active" ? "Active student" : data.membership.status}
          </Badge>
          <h1>{name}</h1>
          <p>
            {activeBatches.map((b) => b.batch.name).join(", ") || "No batch"}
            {data.membership.joinedAt ? ` · Joined ${fmtDate(data.membership.joinedAt, { month: "long", year: "numeric" })}` : ""}
          </p>
        </div>
        <div className="row-actions">
          <Button variant="secondary" icon="Pencil" onClick={() => setEditing(true)}>
            Edit
          </Button>
          {data.membership.status === "active" ? (
            <Button
              variant="secondary"
              icon="Ban"
              onClick={() =>
                run(async () => {
                  await call("PATCH", `/admin/students/${data.membership.id}`, { status: "blocked" })
                  toast(`${name} blocked`)
                  await reload()
                })
              }
            >
              Block
            </Button>
          ) : data.membership.status === "blocked" ? (
            <Button
              variant="secondary"
              icon="Unlock"
              onClick={() =>
                run(async () => {
                  await call("PATCH", `/admin/students/${data.membership.id}`, { status: "active" })
                  toast(`${name} unblocked`)
                  await reload()
                })
              }
            >
              Unblock
            </Button>
          ) : null}
          <Button
            variant="danger"
            icon="UserMinus"
            onClick={() => {
              if (!window.confirm(`Remove ${name} from your institute? Their records are kept.`)) return
              void run(async () => {
                await call("POST", `/admin/students/${data.membership.id}/remove`)
                toast(`${name} removed`)
                navigate("/admin/students")
              })
            }}
          >
            Remove
          </Button>
        </div>
      </div>
      {actError && <small className="field-error">{actError}</small>}
      <div className="quick-stats">
        <StatCard label="Attendance" value={attPct != null ? `${attPct}%` : "–"} detail="Last 30 days" icon="CalendarCheck" tone="success" />
        <StatCard label="Test average" value={avg != null ? `${avg}%` : "–"} detail={`${data.marks.length} tests`} icon="ClipboardCheck" tone="brand" />
        <StatCard label="Fees due" value={inr(outstanding)} detail={outstanding ? "Outstanding" : "All clear"} icon="WalletCards" tone="warning" />
      </div>
      <div className="dashboard-grid">
        <section className="panel">
          <h2>Student details</h2>
          <div className="detail-list">
            <span>
              <small>Phone</small>
              <strong>{data.user?.phone ?? "—"}</strong>
            </span>
            <span>
              <small>Roll no.</small>
              <strong>{data.membership.rollNo ?? "—"}</strong>
            </span>
            <span>
              <small>Parent</small>
              <strong>
                {data.guardians.length ? data.guardians.map((g) => [g.name || "Parent", g.phone, g.email].filter(Boolean).join(" · ")).join(", ") : "Not linked"}
              </strong>
            </span>
            <span>
              <small>Batches</small>
              <strong>{activeBatches.map((b) => b.batch.name).join(", ") || "—"}</strong>
            </span>
            {data.membership.joinNote && (
              <span>
                <small>Note when joining</small>
                <strong>{data.membership.joinNote}</strong>
              </span>
            )}
          </div>
          <div className="row-actions">
            {data.membership.status === "active" && (
              <Button variant="secondary" icon="Layers3" onClick={() => setMoving(true)}>
                Change batch
              </Button>
            )}
            <Button variant="secondary" icon="Link" onClick={() => setLinking(true)}>
              Link a parent
            </Button>
          </div>
        </section>
        <section className="panel">
          <h2>Recent activity</h2>
          <div className="timeline">
            {timeline.map((t, i) => (
              <div key={i}>
                <i />
                <span>
                  <strong>{t.text}</strong>
                  <small>{fmtDate(t.at)}</small>
                </span>
              </div>
            ))}
            {timeline.length === 0 && <p className="inline-note">No tests or payments yet.</p>}
          </div>
        </section>
      </div>
      <section className="panel">
        <div className="panel-header">
          <div>
            <h2>Fee history</h2>
            <p>Invoices and payments</p>
          </div>
          <Link to={`/admin/fees?membershipId=${data.membership.id}`}>Open in fee tracker</Link>
        </div>
        <div className="data-table fee-table">
          {data.invoices.map((i) => (
            <div className="table-row" key={i.id}>
              <span>
                <strong>{monthLabel(i.period.slice(0, 7))}</strong>
              </span>
              <span>{inr(i.amount)}</span>
              <span>Due {fmtDate(i.dueDate)}</span>
              <span>Paid {inr(i.amountPaid)}</span>
              <span>
                <Badge tone={i.status === "paid" ? "success" : i.status === "waived" ? "neutral" : "warning"}>{i.status}</Badge>
              </span>
              <span />
            </div>
          ))}
          {data.invoices.length === 0 && <p className="inline-note">No invoices yet.</p>}
        </div>
      </section>

      {editing && (
        <Drawer
          title="Edit student"
          onClose={() => setEditing(false)}
          busy={busy}
          error={actError}
          onSubmit={() =>
            run(async () => {
              await call("PATCH", `/admin/students/${data.membership.id}`, {
                displayName: form.displayName.trim() || undefined,
                rollNo: form.rollNo.trim() || null,
              })
              toast("Saved")
              setEditing(false)
              await reload()
            })
          }
        >
          <label>
            Display name
            <input required value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} />
          </label>
          <label>
            Roll no.
            <input value={form.rollNo} onChange={(e) => setForm({ ...form, rollNo: e.target.value })} />
          </label>
        </Drawer>
      )}
      {moving && (
        <ChangeBatchesDrawer
          membershipId={data.membership.id}
          name={name}
          current={activeBatches.map((b) => b.batch.id)}
          onClose={() => setMoving(false)}
          onDone={() => {
            setMoving(false)
            void reload()
          }}
        />
      )}
      {linking && (
        <Drawer
          title="Link a parent"
          subtitle="The parent signs in on your page with this email and sees this student’s attendance, fees and results."
          onClose={() => setLinking(false)}
          busy={busy}
          error={actError}
          submitLabel="Link parent"
          onSubmit={() =>
            run(async () => {
              await call("POST", `/admin/students/${data.membership.id}/guardians`, {
                email: parent.email.trim(),
                phone: parent.phone.trim() || undefined,
                name: parent.name.trim() || undefined,
              })
              toast("Parent linked")
              setLinking(false)
              await reload()
            })
          }
        >
          <label>
            Parent name
            <input value={parent.name} onChange={(e) => setParent({ ...parent, name: e.target.value })} />
          </label>
          <label>
            Parent email (used to sign in)
            <input required type="email" value={parent.email} onChange={(e) => setParent({ ...parent, email: e.target.value })} />
          </label>
          <label>
            Parent contact number (optional)
            <input inputMode="numeric" value={parent.phone} onChange={(e) => setParent({ ...parent, phone: e.target.value })} />
          </label>
        </Drawer>
      )}
    </>
  )
}

// ═════════════════════════════════════════════════════════════════════════
// Batches
// ═════════════════════════════════════════════════════════════════════════
function BatchDrawer({ batch, onClose, onDone }: { batch?: Batch; onClose: () => void; onDone: () => void }) {
  const call = useTenantCall()
  const { toast } = useApp()
  const { busy, error, run } = useAction()
  const [f, setF] = useState({
    name: batch?.name ?? "",
    subject: batch?.subject ?? "",
    board: batch?.board ?? "",
    description: batch?.description ?? "",
    fee: batch ? String(batch.feeAmount / 100) : "",
    feeCycle: batch?.feeCycle ?? "monthly",
    capacity: batch?.capacity ? String(batch.capacity) : "",
    isPublic: batch?.isPublic ?? true,
  })
  const [slots, setSlots] = useState<Slot[]>(batch?.scheduleJson ?? [])
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }))
  return (
    <Drawer
      title={batch ? "Edit batch" : "Create batch"}
      subtitle="Public batches appear on your website."
      onClose={onClose}
      busy={busy}
      error={error}
      submitLabel={batch ? "Save batch" : "Create batch"}
      onSubmit={() =>
        run(async () => {
          for (const s of slots) if (s.end <= s.start) throw new Error(`${DAY_LABEL[s.day]}: end time must be after start time`)
          const body = {
            name: f.name.trim(),
            subject: f.subject.trim() || null,
            board: f.board.trim() || null,
            description: f.description.trim() || null,
            schedule: slots,
            feeAmount: toPaise(f.fee || 0),
            feeCycle: f.feeCycle,
            capacity: f.capacity ? Number(f.capacity) : null,
            isPublic: f.isPublic,
          }
          if (batch) await call("PATCH", `/admin/batches/${batch.id}`, body)
          else await call("POST", "/admin/batches", body)
          toast(batch ? "Batch saved" : `${f.name} created`)
          onDone()
        })
      }
    >
      <label>
        Batch name
        <input required placeholder="e.g. Class 10 Mathematics" value={f.name} onChange={(e) => set("name", e.target.value)} />
      </label>
      <div className="two-col">
        <label>
          Subject
          <input value={f.subject} onChange={(e) => set("subject", e.target.value)} />
        </label>
        <label>
          Board / level
          <input placeholder="CBSE, ICSE…" value={f.board} onChange={(e) => set("board", e.target.value)} />
        </label>
      </div>
      <div className="two-col">
        <label>
          Fee (₹)
          <input required type="number" min={0} step="1" value={f.fee} onChange={(e) => set("fee", e.target.value)} />
        </label>
        <label>
          Fee cycle
          <select value={f.feeCycle} onChange={(e) => set("feeCycle", e.target.value as Batch["feeCycle"])}>
            <option value="monthly">Monthly</option>
            <option value="quarterly">Quarterly</option>
            <option value="yearly">Yearly</option>
            <option value="one_time">One-time</option>
          </select>
        </label>
      </div>
      <label>
        Seats (leave empty for unlimited)
        <input type="number" min={1} value={f.capacity} onChange={(e) => set("capacity", e.target.value)} />
      </label>
      <label>
        Weekly schedule
        <div className="form-stack">
          {slots.map((s, i) => (
            <div className="slot-row" key={i}>
              <select value={s.day} onChange={(e) => setSlots(slots.map((x, j) => (j === i ? { ...x, day: e.target.value as Slot["day"] } : x)))}>
                {DAYS.map((d) => (
                  <option key={d} value={d}>
                    {DAY_LABEL[d]}
                  </option>
                ))}
              </select>
              <input type="time" value={s.start} onChange={(e) => setSlots(slots.map((x, j) => (j === i ? { ...x, start: e.target.value } : x)))} />
              <input type="time" value={s.end} onChange={(e) => setSlots(slots.map((x, j) => (j === i ? { ...x, end: e.target.value } : x)))} />
              <button type="button" className="icon-button" aria-label="Remove slot" onClick={() => setSlots(slots.filter((_, j) => j !== i))}>
                <Icon name="X" />
              </button>
            </div>
          ))}
          <Button
            variant="secondary"
            icon="Plus"
            onClick={() => setSlots([...slots, { day: slots.length ? DAYS[(DAYS.indexOf(slots[slots.length - 1].day) + 2) % 7] : "mon", start: slots[0]?.start ?? "17:00", end: slots[0]?.end ?? "18:30" }])}
          >
            Add class time
          </Button>
        </div>
      </label>
      <label>
        Description (shown on your website)
        <textarea rows={3} value={f.description} onChange={(e) => set("description", e.target.value)} />
      </label>
      <label className="check-line">
        <input type="checkbox" checked={f.isPublic} onChange={(e) => set("isPublic", e.target.checked)} /> Show on my website
      </label>
    </Drawer>
  )
}

export function AdminBatches() {
  const [showArchived, setShowArchived] = useState(false)
  const { data, error, loading, reload } = useTenantData<Paged<Batch>>(`/admin/batches?status=${showArchived ? "archived" : "active"}&limit=100`)
  const [creating, setCreating] = useState(false)
  const items = data?.items ?? []
  const totalStudents = items.reduce((s, b) => s + (b.studentCount ?? 0), 0)
  return (
    <>
      <PageHeader
        eyebrow="Classes"
        title="Batches"
        description={`${items.length} ${showArchived ? "archived" : "active"} batches with ${totalStudents} students.`}
        action={
          <Button icon="Plus" onClick={() => setCreating(true)}>
            Create batch
          </Button>
        }
      />
      <div className="filter-row">
        <button className={!showArchived ? "active" : ""} onClick={() => setShowArchived(false)}>
          Active
        </button>
        <button className={showArchived ? "active" : ""} onClick={() => setShowArchived(true)}>
          Archived
        </button>
      </div>
      <Loadable loading={loading} error={error} empty={!loading && items.length === 0} emptyIcon="Layers3" emptyTitle="No batches yet" emptyText="Create your first batch to start enrolling students.">
        <div className="batch-grid">
          {items.map((b, i) => {
            const count = b.studentCount ?? 0
            const fill = b.capacity ? Math.min(100, Math.round((count / b.capacity) * 100)) : 0
            return (
              <Link to={`/admin/batches/${b.id}`} className="batch-card" key={b.id}>
                <div>
                  <span className={`batch-symbol symbol-${i % 3}`}>
                    <Icon name={i % 3 === 0 ? "Sigma" : i % 3 === 1 ? "FlaskConical" : "Atom"} />
                  </span>
                  <Badge tone={b.status === "active" ? "success" : "neutral"}>{b.status === "active" ? (b.isPublic ? "Active" : "Private") : "Archived"}</Badge>
                </div>
                <h3>{b.name}</h3>
                <p>{scheduleText(b.scheduleJson)}</p>
                <div>
                  <span>
                    <Icon name="Users" size={15} />
                    {count} students
                  </span>
                  <span>
                    <Icon name="IndianRupee" size={15} />
                    {inr(b.feeAmount)}
                    {cycleLabel[b.feeCycle]}
                  </span>
                </div>
                <span className="batch-progress">
                  <i style={{ width: `${b.capacity ? fill : 100}%` }} />
                </span>
                <small>{b.capacity ? `${Math.max(b.capacity - count, 0)} seats available` : "Unlimited seats"}</small>
              </Link>
            )
          })}
        </div>
      </Loadable>
      {creating && (
        <BatchDrawer
          onClose={() => setCreating(false)}
          onDone={() => {
            setCreating(false)
            void reload()
          }}
        />
      )}
    </>
  )
}

interface BatchDetailData {
  batch: Batch
  students: { id: string; rollNo: string | null; displayName: string | null; status: string; joinedAt: string; user: { name: string; phone: string; avatarUrl: string | null } }[]
}

export function BatchDetail() {
  const { id } = useParams()
  const call = useTenantCall()
  const { toast } = useApp()
  const { data, error, loading, reload } = useTenantData<BatchDetailData>(`/admin/batches/${id}`)
  const fees = useTenantData<Paged<Invoice> & { totals: { billedPaise: number; collectedPaise: number; outstandingPaise: number } }>(
    `/admin/fees?batchId=${id}&period=${thisMonth()}&limit=1`,
  )
  const [editing, setEditing] = useState(false)
  const [adding, setAdding] = useState(false)
  const [search, setSearch] = useState("")
  const [picked, setPicked] = useState<string[]>([])
  const candidates = useMembers({ status: "active", limit: 100 })
  const { busy, error: actError, run } = useAction()

  if (loading && !data) return <p className="loading-line">Loading…</p>
  if (error || !data) return <EmptyState icon="TriangleAlert" title="Batch not found" text={error ?? ""} />
  const { batch, students } = data
  const inBatch = new Set(students.map((s) => s.id))
  const shown = students.filter((s) => `${s.displayName ?? ""} ${s.user.name} ${s.user.phone} ${s.rollNo ?? ""}`.toLowerCase().includes(search.toLowerCase()))
  const t = fees.data?.totals

  return (
    <>
      <div className="back-row">
        <Link to="/admin/batches">
          <Icon name="ArrowLeft" />
          Back to batches
        </Link>
      </div>
      <PageHeader
        eyebrow={batch.status === "active" ? "Active batch" : "Archived batch"}
        title={batch.name}
        description={scheduleText(batch.scheduleJson)}
        action={
          <>
            <Button variant="secondary" icon="Pencil" onClick={() => setEditing(true)}>
              Edit batch
            </Button>
            {batch.status === "active" ? (
              <>
                <Button icon="UserPlus" onClick={() => setAdding(true)}>
                  Add students
                </Button>
                <Button
                  variant="secondary"
                  icon="Archive"
                  onClick={() => {
                    if (!window.confirm(`Archive ${batch.name}? Students stay enrolled in your records.`)) return
                    void run(async () => {
                      await call("DELETE", `/admin/batches/${batch.id}`)
                      toast("Batch archived")
                      await reload()
                    })
                  }}
                >
                  Archive
                </Button>
              </>
            ) : (
              <Button
                icon="ArchiveRestore"
                onClick={() =>
                  run(async () => {
                    await call("PATCH", `/admin/batches/${batch.id}`, { status: "active" })
                    toast("Batch restored")
                    await reload()
                  })
                }
              >
                Restore
              </Button>
            )}
          </>
        }
      />
      {actError && <small className="field-error">{actError}</small>}
      <div className="quick-stats">
        <StatCard
          label="Students"
          value={String(students.length)}
          detail={batch.capacity ? `${Math.max(batch.capacity - students.length, 0)} seats available` : "Unlimited seats"}
          icon="Users"
          tone="brand"
        />
        <StatCard label="Fee" value={inr(batch.feeAmount)} detail={cycleLabel[batch.feeCycle].replace("/", "per ").trim()} icon="IndianRupee" tone="success" />
        <StatCard
          label={`${monthLabel(thisMonth()).split(" ")[0]} fees`}
          value={inr(t?.collectedPaise)}
          detail={t ? `${inr(t.outstandingPaise)} pending` : "No invoices yet"}
          icon="WalletCards"
          tone="warning"
        />
      </div>
      <section className="panel">
        <div className="panel-header">
          <div>
            <h2>Students in this batch</h2>
            <p>{students.length} enrolled</p>
          </div>
          <div className="search-box small">
            <Icon name="Search" />
            <input placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
        </div>
        <div className="data-table student-table">
          {shown.map((s) => (
            <div className="table-row" key={s.id}>
              <span className="student-cell">
                <Avatar initials={initialsOf(s.displayName || s.user.name)} color={colorOf(s.id)} />
                <span>
                  <strong>{s.displayName || s.user.name}</strong>
                  <small>
                    {s.user.phone}
                    {s.rollNo ? ` · Roll ${s.rollNo}` : ""}
                  </small>
                </span>
              </span>
              <span>Joined {fmtDate(s.joinedAt)}</span>
              <span className="row-actions">
                <Link to={`/admin/students/${s.id}`}>Profile</Link>
                <button
                  className="icon-button"
                  aria-label={`Remove ${s.user.name} from batch`}
                  onClick={() =>
                    run(async () => {
                      await call("DELETE", `/admin/batches/${batch.id}/students`, { membershipIds: [s.id] })
                      toast(`${s.displayName || s.user.name} removed from batch`)
                      await reload()
                    })
                  }
                >
                  <Icon name="UserMinus" />
                </button>
              </span>
            </div>
          ))}
          {students.length === 0 && <EmptyState icon="Users" title="No students yet" text="Add active students to this batch." />}
        </div>
      </section>

      {editing && (
        <BatchDrawer
          batch={batch}
          onClose={() => setEditing(false)}
          onDone={() => {
            setEditing(false)
            void reload()
          }}
        />
      )}
      {adding && (
        <Drawer
          title="Add students"
          subtitle={`Choose active students to enrol in ${batch.name}.`}
          onClose={() => setAdding(false)}
          busy={busy}
          error={actError}
          submitLabel={`Add ${picked.length || ""} students`}
          onSubmit={() =>
            run(async () => {
              if (!picked.length) throw new Error("Select at least one student")
              await call("POST", `/admin/batches/${batch.id}/students`, { membershipIds: picked })
              toast(`${picked.length} added`)
              setPicked([])
              setAdding(false)
              await reload()
            })
          }
        >
          <div className="pick-list">
            {(candidates.data?.items ?? [])
              .filter((m) => !inBatch.has(m.id))
              .map((m) => (
                <label key={m.id}>
                  <input
                    type="checkbox"
                    checked={picked.includes(m.id)}
                    onChange={(e) => setPicked((p) => (e.target.checked ? [...p, m.id] : p.filter((x) => x !== m.id)))}
                  />
                  {memberName(m)} <span className="inline-note">{memberContact(m)}</span>
                </label>
              ))}
            {candidates.data && candidates.data.items.filter((m) => !inBatch.has(m.id)).length === 0 && (
              <span className="inline-note">All active students are already in this batch.</span>
            )}
          </div>
        </Drawer>
      )}
    </>
  )
}

// ═════════════════════════════════════════════════════════════════════════
// Attendance
// ═════════════════════════════════════════════════════════════════════════
type AttStatus = "present" | "absent" | "late" | "leave"
interface Roster {
  batch: { id: string; name: string }
  date: string
  students: { id: string; rollNo: string | null; displayName: string | null; user: { name: string; avatarUrl: string | null }; status: AttStatus | null }[]
  summary: { total: number; marked: number }
}

export function AdminAttendance() {
  const { toast } = useApp()
  const call = useTenantCall()
  const batches = useActiveBatches()
  const [batchId, setBatchId] = useState(() => new URLSearchParams(window.location.search).get("batchId") ?? "")
  const [date, setDate] = useState(todayIST())
  const roster = useTenantData<Roster>(batchId ? `/admin/attendance?batchId=${batchId}&date=${date}` : null)
  const [marks, setMarks] = useState<Record<string, AttStatus>>({})
  const { busy, error, run } = useAction()

  useEffect(() => {
    if (!batchId && batches.data?.items.length) {
      const today = todayKey()
      setBatchId((batches.data.items.find((b) => b.scheduleJson?.some((s) => s.day === today)) ?? batches.data.items[0]).id)
    }
  }, [batches.data, batchId])

  useEffect(() => {
    if (roster.data) setMarks(Object.fromEntries(roster.data.students.filter((s) => s.status).map((s) => [s.id, s.status as AttStatus])))
  }, [roster.data])

  const students = roster.data?.students ?? []
  const present = students.filter((s) => marks[s.id] === "present" || marks[s.id] === "late").length
  const unmarked = students.filter((s) => !marks[s.id]).length
  const setOne = (id: string, st: AttStatus) => setMarks((m) => ({ ...m, [id]: st }))

  return (
    <>
      <PageHeader
        eyebrow="Daily attendance"
        title="Mark attendance"
        description={fmtDate(date, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}
        action={
          <>
            <input type="date" className="control" value={date} max={todayIST()} onChange={(e) => setDate(e.target.value)} />
            <select className="control" value={batchId} onChange={(e) => setBatchId(e.target.value)}>
              {(batches.data?.items ?? []).map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </>
        }
      />
      {batches.data?.items.length === 0 ? (
        <EmptyState icon="Layers3" title="No batches yet" text="Create a batch and add students to start taking attendance." />
      ) : (
        <>
          <div className="attendance-toolbar">
            <div>
              <span className="stat-icon stat-success">
                <Icon name="Users" />
              </span>
              <p>
                <strong>{present} present</strong>
                <small>
                  of {students.length} students{unmarked ? ` · ${unmarked} not marked` : ""}
                </small>
              </p>
            </div>
            <Button variant="secondary" onClick={() => setMarks(Object.fromEntries(students.map((s) => [s.id, "present" as AttStatus])))} icon="CheckCheck">
              Mark all present
            </Button>
            <Button
              disabled={busy || !students.length}
              onClick={() =>
                run(async () => {
                  const records = Object.entries(marks).map(([membershipId, status]) => ({ membershipId, status }))
                  if (!records.length) throw new Error("Mark at least one student")
                  await call("PUT", "/admin/attendance", { batchId, date, records })
                  toast(`Attendance saved for ${roster.data?.batch.name}`)
                  await roster.reload()
                })
              }
              icon="Save"
            >
              {busy ? "Saving…" : "Save attendance"}
            </Button>
          </div>
          {error && <small className="field-error">{error}</small>}
          <section className="panel roll-call">
            <Loadable loading={roster.loading} error={roster.error} empty={!roster.loading && students.length === 0} emptyIcon="Users" emptyTitle="No students in this batch" emptyText="Add students to the batch first.">
              {students.map((s) => (
                <div key={s.id}>
                  <Avatar initials={initialsOf(s.displayName || s.user.name)} color={colorOf(s.id)} />
                  <span>
                    <strong>{s.displayName || s.user.name}</strong>
                    <small>{s.rollNo ? `Roll no. ${s.rollNo}` : "No roll no."}</small>
                  </span>
                  <div className="attendance-toggle">
                    <button className={marks[s.id] === "present" ? "active present-button" : ""} onClick={() => setOne(s.id, "present")}>
                      <Icon name="Check" />
                      Present
                    </button>
                    <button className={marks[s.id] === "late" ? "active present-button" : ""} onClick={() => setOne(s.id, "late")}>
                      <Icon name="Clock3" />
                      Late
                    </button>
                    <button className={marks[s.id] === "absent" ? "active absent-button" : ""} onClick={() => setOne(s.id, "absent")}>
                      <Icon name="X" />
                      Absent
                    </button>
                    <button className={marks[s.id] === "leave" ? "active absent-button" : ""} onClick={() => setOne(s.id, "leave")}>
                      <Icon name="Plane" />
                      Leave
                    </button>
                  </div>
                </div>
              ))}
            </Loadable>
          </section>
        </>
      )}
    </>
  )
}

// ═════════════════════════════════════════════════════════════════════════
// Fees
// ═════════════════════════════════════════════════════════════════════════
type FeesPage = Paged<Invoice> & { totals: { billedPaise: number; collectedPaise: number; outstandingPaise: number } }

export function AdminFees() {
  const { toast } = useApp()
  const call = useTenantCall()
  const params = new URLSearchParams(window.location.search)
  const [status, setStatus] = useState<"open" | "paid" | "waived" | "">("open")
  const [period, setPeriod] = useState("")
  const [search, setSearch] = useState("")
  const [page, setPage] = useState(1)
  const membershipId = params.get("membershipId") ?? ""
  const qs = new URLSearchParams(
    Object.entries({ status, period, search: search.trim(), membershipId, page: String(page), limit: "20" }).filter(([, v]) => v),
  ).toString()
  const { data, error, loading, reload } = useTenantData<FeesPage>(`/admin/fees?${qs}`)
  const month = useTenantData<FeesPage>(`/admin/fees?period=${thisMonth()}&limit=1`)
  const [paying, setPaying] = useState<Invoice | null>(null)
  const { busy, error: actError, run } = useAction()
  const refresh = () => {
    void reload()
    void month.reload()
  }

  const mt = month.data?.totals
  return (
    <>
      <PageHeader
        eyebrow={monthLabel(thisMonth())}
        title="Fee tracker"
        description={
          mt && mt.billedPaise
            ? `${Math.round((mt.collectedPaise / mt.billedPaise) * 100)}% collected · ${inr(mt.outstandingPaise)} still due.`
            : "Generate this month’s invoices to start tracking."
        }
        action={
          <>
            <Button
              variant="secondary"
              icon="FilePlus2"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const r = await call<{ created: number; candidates: number }>("POST", "/admin/fees/generate", { month: thisMonth() })
                  toast(r.created ? `${r.created} invoices created for ${monthLabel(thisMonth())}` : "Invoices are already up to date")
                  refresh()
                })
              }
            >
              Generate {monthLabel(thisMonth()).split(" ")[0]} invoices
            </Button>
            <Button
              icon="MessageCircle"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const r = await call<{ sent: number; skipped: number; failed: number; reason?: string }>("POST", "/admin/fees/remind", {})
                  toast(r.reason ? `Reminders not sent: ${r.reason}` : `${r.sent} reminders sent${r.skipped ? `, ${r.skipped} already reminded` : ""}`)
                })
              }
            >
              Remind all due
            </Button>
          </>
        }
      />
      <UpiClaimsPanel onChanged={() => refresh()} />
      {actError && <small className="field-error">{actError}</small>}
      <div className="quick-stats">
        <StatCard label="Billed this month" value={inr(mt?.billedPaise)} detail={`${month.data?.total ?? 0} invoices`} icon="CircleDollarSign" tone="brand" />
        <StatCard label="Collected" value={inr(mt?.collectedPaise)} detail={monthLabel(thisMonth())} icon="CircleCheck" tone="success" />
        <StatCard label="Pending" value={inr(mt?.outstandingPaise)} detail="This month" icon="Clock3" tone="warning" />
      </div>
      <div className="toolbar">
        <div className="search-box">
          <Icon name="Search" />
          <input placeholder="Search students" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1) }} />
        </div>
        <select className="control" value={status} onChange={(e) => { setStatus(e.target.value as typeof status); setPage(1) }}>
          <option value="open">Pending & overdue</option>
          <option value="paid">Paid</option>
          <option value="waived">Waived</option>
          <option value="">All invoices</option>
        </select>
        <input type="month" className="control" value={period} onChange={(e) => { setPeriod(e.target.value); setPage(1) }} />
      </div>
      <section className="panel table-panel">
        <div className="data-table fee-admin-table">
          <div className="table-row table-head">
            <span>Student</span>
            <span>Batch</span>
            <span>Amount</span>
            <span>Due date</span>
            <span>Status</span>
            <span></span>
          </div>
          {data?.items.map((i) => {
            const name = i.membership.displayName || i.membership.user.name
            const due = i.amount - i.amountPaid
            const overdue = isOverdue(i)
            return (
              <div className="table-row" key={i.id}>
                <span className="student-cell">
                  <Avatar initials={initialsOf(name)} color={colorOf(i.membership.id)} />
                  <span>
                    <strong>{name}</strong>
                    <small>{monthLabel(i.period.slice(0, 7)) !== "Invalid Date" && /^\d{4}-\d{2}$/.test(i.period) ? monthLabel(i.period) : i.period}</small>
                  </span>
                </span>
                <span>{i.batch?.name ?? "—"}</span>
                <span>
                  {inr(i.amount)}
                  {i.status === "partial" && <small className="inline-note"> · {inr(due)} left</small>}
                </span>
                <span>{fmtDate(i.dueDate)}</span>
                <Badge tone={i.status === "paid" ? "success" : i.status === "waived" ? "neutral" : overdue ? "danger" : "warning"}>
                  {i.status === "paid" ? "Paid" : i.status === "waived" ? "Waived" : overdue ? "Overdue" : i.status === "partial" ? "Partial" : "Pending"}
                </Badge>
                <span className="row-actions">
                  {(i.status === "due" || i.status === "partial") && (
                    <>
                      <Button variant="secondary" icon="IndianRupee" onClick={() => setPaying(i)}>
                        Record
                      </Button>
                      <Button
                        variant="ghost"
                        icon="MessageCircle"
                        onClick={() =>
                          run(async () => {
                            const r = await call<{ sent: number; skipped: number; reason?: string }>("POST", "/admin/fees/remind", { invoiceIds: [i.id] })
                            toast(r.reason ? `Not sent: ${r.reason}` : r.sent ? `Reminder sent to ${name}` : `${name} was reminded recently`)
                          })
                        }
                      >
                        Remind
                      </Button>
                    </>
                  )}
                  {i.status === "due" && (
                    <Button
                      variant="ghost"
                      onClick={() => {
                        if (!window.confirm(`Waive ${inr(i.amount)} for ${name}?`)) return
                        void run(async () => {
                          await call("PATCH", `/admin/fees/${i.id}`, { status: "waived" })
                          toast("Invoice waived")
                          refresh()
                        })
                      }}
                    >
                      Waive
                    </Button>
                  )}
                </span>
              </div>
            )
          })}
          {!loading && data?.items.length === 0 && (
            <EmptyState icon="ReceiptText" title="No invoices here" text={status === "open" ? "Nothing pending. 🎉" : "Try another filter."} />
          )}
          {error && <EmptyState icon="TriangleAlert" title="Couldn’t load fees" text={error} />}
        </div>
      </section>
      {data && data.totalPages > 1 && (
        <div className="pagination">
          <span>
            Page {data.page} of {data.totalPages} · {data.total} invoices
          </span>
          <div>
            <button disabled={page <= 1} onClick={() => setPage(page - 1)}>
              <Icon name="ChevronLeft" />
            </button>
            <button className="active">{page}</button>
            <button disabled={page >= data.totalPages} onClick={() => setPage(page + 1)}>
              <Icon name="ChevronRight" />
            </button>
          </div>
        </div>
      )}
      {paying && (
        <RecordPaymentDrawer
          invoice={paying}
          onClose={() => setPaying(null)}
          onDone={() => {
            setPaying(null)
            refresh()
          }}
        />
      )}
    </>
  )
}

function RecordPaymentDrawer({ invoice, onClose, onDone }: { invoice: Invoice; onClose: () => void; onDone: () => void }) {
  const call = useTenantCall()
  const { toast } = useApp()
  const { busy, error, run } = useAction()
  const remaining = invoice.amount - invoice.amountPaid
  const [amount, setAmount] = useState(String(remaining / 100))
  const [method, setMethod] = useState<"cash" | "upi">("cash")
  const [reference, setReference] = useState("")
  const [paidOn, setPaidOn] = useState(todayIST())
  // One key per drawer: double-clicks and retries can't record the payment twice.
  const [key] = useState(newIdempotencyKey)
  const name = invoice.membership.displayName || invoice.membership.user.name
  return (
    <Drawer
      title="Record payment"
      subtitle={`${name} · ${invoice.batch?.name ?? ""} · ${inr(remaining)} due`}
      onClose={onClose}
      busy={busy}
      error={error}
      submitLabel="Record payment"
      onSubmit={() =>
        run(async () => {
          const r = await call<{ payment: { receiptNo: string } }>(
            "POST",
            "/admin/payments",
            {
              invoiceId: invoice.id,
              amount: toPaise(amount),
              method,
              reference: reference.trim() || undefined,
              paidAt: new Date(`${paidOn}T12:00:00+05:30`).toISOString(),
            },
            key,
          )
          toast(`Payment recorded · Receipt ${r.payment.receiptNo}`)
          onDone()
        })
      }
    >
      <div className="two-col">
        <label>
          Amount (₹)
          <input required type="number" min={1} max={remaining / 100} step="1" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </label>
        <label>
          Paid on
          <input type="date" max={todayIST()} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
        </label>
      </div>
      <label>
        Method
        <select value={method} onChange={(e) => setMethod(e.target.value as "cash" | "upi")}>
          <option value="cash">Cash</option>
          <option value="upi">UPI</option>
        </select>
      </label>
      {method === "upi" && (
        <label>
          UPI transaction ID (optional)
          <input value={reference} onChange={(e) => setReference(e.target.value)} />
        </label>
      )}
    </Drawer>
  )
}

// ═════════════════════════════════════════════════════════════════════════
// Tests
// ═════════════════════════════════════════════════════════════════════════
interface TestDetail {
  test: Test
  students: { id: string; rollNo: string | null; displayName: string | null; user: { name: string }; marks: string | number | null; remark: string | null }[]
}

export function AdminTests() {
  const [filter, setFilter] = useState<"all" | "upcoming" | "pending" | "done">("all")
  const { data, error, loading, reload } = useTenantData<Paged<Test>>("/admin/tests?limit=100")
  const batches = useActiveBatches()
  const [creating, setCreating] = useState(false)
  const [marksFor, setMarksFor] = useState<Test | null>(null)
  const size = useMemo(() => new Map((batches.data?.items ?? []).map((b) => [b.id, b.studentCount ?? 0])), [batches.data])
  const today = todayIST()
  const state = (t: Test) => {
    const n = size.get(t.batchId) ?? 0
    if (t.date.slice(0, 10) > today) return "upcoming"
    if (t._count.marks < n || n === 0) return "pending"
    return "done"
  }
  const items = data?.items ?? []
  const count = (k: typeof filter) => (k === "all" ? items.length : items.filter((t) => state(t) === k).length)
  const shown = filter === "all" ? items : items.filter((t) => state(t) === filter)

  return (
    <>
      <PageHeader
        eyebrow="Assessment"
        title="Tests"
        description="Create tests and record marks. Students see their results instantly."
        action={
          <Button icon="Plus" onClick={() => setCreating(true)} disabled={!batches.data?.items.length}>
            Create test
          </Button>
        }
      />
      <div className="filter-row">
        {(
          [
            ["all", "All tests"],
            ["upcoming", "Upcoming"],
            ["pending", "Marks pending"],
            ["done", "Completed"],
          ] as const
        ).map(([k, label]) => (
          <button key={k} className={filter === k ? "active" : ""} onClick={() => setFilter(k)}>
            {label} <span>{count(k)}</span>
          </button>
        ))}
      </div>
      <Loadable loading={loading} error={error} empty={!loading && shown.length === 0} emptyIcon="ClipboardCheck" emptyTitle="No tests" emptyText={batches.data?.items.length ? "Create a test for one of your batches." : "Create a batch first."}>
        <div className="test-admin-list">
          {shown.map((t, i) => {
            const st = state(t)
            return (
              <div key={t.id}>
                <span className={`test-date test-${i % 3}`}>
                  <strong>{fmtDay(t.date)}</strong>
                  <small>{fmtMon(t.date)}</small>
                </span>
                <div>
                  <Badge tone={st === "upcoming" ? "brand" : st === "pending" ? "warning" : "success"}>
                    {st === "upcoming" ? "Upcoming" : st === "pending" ? "Marks pending" : "Completed"}
                  </Badge>
                  <h3>{t.title}</h3>
                  <p>
                    {t.batch.name} · {t.maxMarks} marks · {fmtDate(t.date)}
                  </p>
                </div>
                <div>
                  <small>MARKS ENTERED</small>
                  <strong>
                    {t._count.marks} / {size.get(t.batchId) ?? "–"}
                  </strong>
                </div>
                <Button variant={st === "pending" ? "primary" : "secondary"} onClick={() => setMarksFor(t)}>
                  {st === "done" ? "View marks" : "Enter marks"}
                </Button>
              </div>
            )
          })}
        </div>
      </Loadable>
      {creating && (
        <TestDrawer
          batches={batches.data?.items ?? []}
          onClose={() => setCreating(false)}
          onDone={() => {
            setCreating(false)
            void reload()
          }}
        />
      )}
      {marksFor && (
        <MarksDrawer
          test={marksFor}
          onClose={() => setMarksFor(null)}
          onDone={() => {
            setMarksFor(null)
            void reload()
          }}
        />
      )}
    </>
  )
}

function TestDrawer({ batches, onClose, onDone }: { batches: Batch[]; onClose: () => void; onDone: () => void }) {
  const call = useTenantCall()
  const { toast } = useApp()
  const { busy, error, run } = useAction()
  const [f, setF] = useState({ batchId: batches[0]?.id ?? "", title: "", maxMarks: "50", date: todayIST() })
  return (
    <Drawer
      title="Create test"
      onClose={onClose}
      busy={busy}
      error={error}
      submitLabel="Create test"
      onSubmit={() =>
        run(async () => {
          await call("POST", "/admin/tests", { batchId: f.batchId, title: f.title.trim(), maxMarks: Number(f.maxMarks), date: f.date })
          toast(`${f.title} created`)
          onDone()
        })
      }
    >
      <label>
        Batch
        <select value={f.batchId} onChange={(e) => setF({ ...f, batchId: e.target.value })}>
          {batches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Test title
        <input required placeholder="e.g. Algebra · Chapter Test" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
      </label>
      <div className="two-col">
        <label>
          Maximum marks
          <input required type="number" min={1} max={1000} value={f.maxMarks} onChange={(e) => setF({ ...f, maxMarks: e.target.value })} />
        </label>
        <label>
          Date
          <input required type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} />
        </label>
      </div>
    </Drawer>
  )
}

function MarksDrawer({ test, onClose, onDone }: { test: Test; onClose: () => void; onDone: () => void }) {
  const call = useTenantCall()
  const { toast } = useApp()
  const { data, error: loadError } = useTenantData<TestDetail>(`/admin/tests/${test.id}`)
  const { busy, error, run } = useAction()
  const [marks, setMarks] = useState<Record<string, { marks: string; remark: string }>>({})
  useEffect(() => {
    if (data) {
      setMarks(
        Object.fromEntries(data.students.map((s) => [s.id, { marks: s.marks == null ? "" : String(Number(s.marks)), remark: s.remark ?? "" }])),
      )
    }
  }, [data])
  return (
    <Drawer
      title={test.title}
      subtitle={`${test.batch.name} · out of ${test.maxMarks}`}
      onClose={onClose}
      busy={busy}
      error={error ?? loadError}
      submitLabel="Save marks"
      onSubmit={() =>
        run(async () => {
          const rows = Object.entries(marks)
            .filter(([, v]) => v.marks.trim() !== "")
            .map(([membershipId, v]) => ({ membershipId, marks: Number(v.marks), remark: v.remark.trim() || null }))
          if (!rows.length) throw new Error("Enter marks for at least one student")
          const over = rows.find((r) => Number.isNaN(r.marks) || r.marks < 0 || r.marks > test.maxMarks)
          if (over) throw new Error(`Marks must be between 0 and ${test.maxMarks}`)
          await call("PUT", `/admin/tests/${test.id}/marks`, { marks: rows })
          toast(`Marks saved for ${rows.length} students`)
          onDone()
        })
      }
    >
      {!data && !loadError && <p className="loading-line">Loading…</p>}
      {data?.students.length === 0 && <p className="inline-note">No students in this batch yet.</p>}
      {data?.students.map((s) => (
        <div className="slot-row" key={s.id}>
          <span>
            <strong>{s.displayName || s.user.name}</strong>
            {s.rollNo && <small className="inline-note"> · {s.rollNo}</small>}
          </span>
          <input
            className="marks-input"
            type="number"
            min={0}
            max={test.maxMarks}
            step="0.5"
            placeholder={`/ ${test.maxMarks}`}
            value={marks[s.id]?.marks ?? ""}
            onChange={(e) => setMarks((m) => ({ ...m, [s.id]: { ...m[s.id], marks: e.target.value } }))}
          />
          <input
            placeholder="Remark"
            value={marks[s.id]?.remark ?? ""}
            onChange={(e) => setMarks((m) => ({ ...m, [s.id]: { ...m[s.id], remark: e.target.value } }))}
          />
          <span />
        </div>
      ))}
    </Drawer>
  )
}

// ═════════════════════════════════════════════════════════════════════════
// Materials
// ═════════════════════════════════════════════════════════════════════════
/** Material type from the file's real MIME type (as checked by the server). */
const typeFromMime = (mime: string) => {
  if (mime === "application/pdf") return "pdf"
  if (mime.includes("word")) return "doc"
  if (mime.includes("presentation") || mime.includes("powerpoint")) return "ppt"
  if (mime.includes("spreadsheet") || mime.includes("excel")) return "sheet"
  if (mime.startsWith("image/")) return "image"
  if (mime.startsWith("video/")) return "video"
  if (mime.startsWith("audio/")) return "audio"
  return "pdf"
}
const fileSize = (b: number | null) => (b == null ? "" : b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`)

export function AdminMaterials() {
  const { toast } = useApp()
  const call = useTenantCall()
  const batches = useActiveBatches()
  const [batchId, setBatchId] = useState("")
  const [type, setType] = useState("")
  const [search, setSearch] = useState("")
  const { data, error, loading, reload } = useTenantData<Paged<Material>>(`/admin/materials?limit=100${batchId ? `&batchId=${batchId}` : ""}`)
  const [adding, setAdding] = useState(false)
  const shown = (data?.items ?? []).filter((m) => (!type || m.type === type) && m.title.toLowerCase().includes(search.toLowerCase()))
  return (
    <>
      <PageHeader
        eyebrow="Content"
        title="Materials"
        description="Share notes, homework and practice resources."
        action={
          <Button icon="Upload" onClick={() => setAdding(true)}>
            Add material
          </Button>
        }
      />
      <div className="toolbar">
        <div className="search-box">
          <Icon name="Search" />
          <input placeholder="Search files" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <select className="control" value={batchId} onChange={(e) => setBatchId(e.target.value)}>
          <option value="">All batches</option>
          {(batches.data?.items ?? []).map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
        <select className="control" value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">All types</option>
          {["pdf", "doc", "ppt", "image", "video", "link"].map((t) => (
            <option key={t} value={t}>
              {t.toUpperCase()}
            </option>
          ))}
        </select>
      </div>
      <section className="panel">
        <Loadable loading={loading} error={error} empty={!loading && shown.length === 0} emptyIcon="LibraryBig" emptyTitle="No materials yet" emptyText="Upload notes or share a link with your students.">
          <div className="admin-material-list">
            {shown.map((m, i) => (
              <div key={m.id}>
                <span className={`big-file-icon file-${i % 3}`}>
                  <Icon name={m.type === "link" ? "Link" : m.type === "video" ? "Video" : m.type === "image" ? "Image" : "FileText"} />
                </span>
                <div>
                  <Badge>{m.type.toUpperCase()}</Badge>
                  <h3>{m.title}</h3>
                  <p>
                    Shared with {m.batch?.name ?? "all students"} · {fmtDate(m.createdAt)}
                    {m.sizeBytes ? ` · ${fileSize(m.sizeBytes)}` : ""}
                  </p>
                </div>
                <OpenMaterial m={m} className="btn btn-secondary">
                  <Icon name="Eye" size={16} /> Open
                </OpenMaterial>
                <button
                  className="icon-button"
                  aria-label={`Remove ${m.title}`}
                  onClick={async () => {
                    if (!window.confirm(`Remove “${m.title}” for students?`)) return
                    try {
                      await call("DELETE", `/admin/materials/${m.id}`)
                      toast("Material removed")
                      void reload()
                    } catch (e) {
                      toast(errorMessage(e))
                    }
                  }}
                >
                  <Icon name="Trash2" />
                </button>
              </div>
            ))}
          </div>
        </Loadable>
      </section>
      {adding && (
        <MaterialDrawer
          batches={batches.data?.items ?? []}
          onClose={() => setAdding(false)}
          onDone={() => {
            setAdding(false)
            void reload()
          }}
        />
      )}
    </>
  )
}

function MaterialDrawer({ batches, onClose, onDone }: { batches: Batch[]; onClose: () => void; onDone: () => void }) {
  const call = useTenantCall()
  const { toast } = useApp()
  const { busy, error, run } = useAction()
  const [mode, setMode] = useState<"file" | "link">("file")
  const [title, setTitle] = useState("")
  const [batchId, setBatchId] = useState("")
  const [url, setUrl] = useState("")
  const [file, setFile] = useState<File | null>(null)
  const [progress, setProgress] = useState<number | null>(null)
  const slug = useTenantSlug()!
  return (
    <Drawer
      title="Add material"
      onClose={onClose}
      busy={busy}
      error={error}
      submitLabel={mode === "file" ? "Upload" : "Share link"}
      onSubmit={() =>
        run(async () => {
          const fileUrl = url.trim()
          let type = "link"
          let fileId: string | undefined
          if (mode === "file") {
            if (!file) throw new Error("Choose a file")
            // Stored privately on Classora's server; students open it through checked links.
            const up = await uploadFile(slug, file, "material", setProgress)
            fileId = up.file.id
            type = typeFromMime(up.file.mimeType)
          } else if (!/^https:\/\//.test(fileUrl)) {
            throw new Error("Links must start with https://")
          }
          await call("POST", "/admin/materials", {
            title: title.trim(),
            batchId: batchId || null,
            type,
            ...(fileId ? { fileId } : { fileUrl }),
          })
          toast(`${title} shared`)
          onDone()
        })
      }
    >
      <div className="filter-row">
        <button type="button" className={mode === "file" ? "active" : ""} onClick={() => setMode("file")}>
          Upload file
        </button>
        <button type="button" className={mode === "link" ? "active" : ""} onClick={() => setMode("link")}>
          Share a link
        </button>
      </div>
      <label>
        Title
        <input required value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label>
        Share with
        <select value={batchId} onChange={(e) => setBatchId(e.target.value)}>
          <option value="">All students</option>
          {batches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
      </label>
      {mode === "file" ? (
        <label>
          File (PDF, Word, PowerPoint, Excel, image, MP4 or MP3 · max 50 MB)
          <input
            type="file"
            accept={ACCEPT_MATERIAL}
            onChange={(e) => {
              const f = e.target.files?.[0] ?? null
              setFile(f)
              setProgress(null)
              if (f && !title) setTitle(f.name.replace(/\.[^.]+$/, ""))
            }}
          />
          {progress !== null && (
            <span className="upload-progress" role="progressbar" aria-valuenow={Math.round(progress * 100)} aria-valuemin={0} aria-valuemax={100}>
              <i style={{ width: `${Math.round(progress * 100)}%` }} />
              <small>{progress < 1 ? `Uploading… ${Math.round(progress * 100)}%` : "Checking the file…"}</small>
            </span>
          )}
        </label>
      ) : (
        <label>
          Link (Google Drive, YouTube…)
          <input required={mode === "link"} placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} />
        </label>
      )}
    </Drawer>
  )
}

// ═════════════════════════════════════════════════════════════════════════
// Notices
// ═════════════════════════════════════════════════════════════════════════
export function AdminNotices() {
  const { toast } = useApp()
  const call = useTenantCall()
  const batches = useActiveBatches()
  const { data, error, loading, reload } = useTenantData<Paged<Notice>>("/admin/notices?limit=50")
  const [f, setF] = useState({ batchId: "", title: "", body: "" })
  const { busy, error: postError, run } = useAction()
  const sizes = new Map((batches.data?.items ?? []).map((b) => [b.id, b.studentCount ?? 0]))
  const everyone = (batches.data?.items ?? []).reduce((s, b) => s + (b.studentCount ?? 0), 0)

  return (
    <>
      <PageHeader eyebrow="Communication" title="Notices" description="Keep students and parents up to date." />
      <div className="admin-notice-grid">
        <div className="notice-list">
          <Loadable loading={loading} error={error} empty={!loading && (data?.items.length ?? 0) === 0} emptyIcon="Bell" emptyTitle="No notices yet" emptyText="Post your first announcement.">
            {data?.items.map((n) => (
              <article key={n.id}>
                <span className="notice-date">
                  <strong>{fmtDay(n.createdAt)}</strong>
                  {fmtMon(n.createdAt)}
                </span>
                <div>
                  <Badge tone={n.batch ? "brand" : "warning"}>{n.batch?.name ?? "All students"}</Badge>
                  <h2>{n.title}</h2>
                  <p>{n.body}</p>
                  <small>
                    Sent to {n.batchId ? (sizes.get(n.batchId) ?? 0) : everyone} students · {timeAgo(n.createdAt)}
                  </small>
                </div>
                <button
                  className="icon-button"
                  aria-label="Delete notice"
                  onClick={async () => {
                    if (!window.confirm("Remove this notice?")) return
                    try {
                      await call("DELETE", `/admin/notices/${n.id}`)
                      toast("Notice removed")
                      void reload()
                    } catch (e) {
                      toast(errorMessage(e))
                    }
                  }}
                >
                  <Icon name="Trash2" />
                </button>
              </article>
            ))}
          </Loadable>
        </div>
        <aside className="panel">
          <h3>New announcement</h3>
          <p>Post an update to a batch or everyone.</p>
          <label>
            Audience
            <select value={f.batchId} onChange={(e) => setF({ ...f, batchId: e.target.value })}>
              <option value="">All students</option>
              {(batches.data?.items ?? []).map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Title
            <input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="e.g. Sunday doubt session" />
          </label>
          <label>
            Message
            <textarea placeholder="Write your announcement…" rows={5} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} />
          </label>
          {postError && <small className="field-error">{postError}</small>}
          <Button
            className="full-button"
            icon="Send"
            disabled={busy}
            onClick={() =>
              run(async () => {
                if (!f.title.trim() || !f.body.trim()) throw new Error("Add a title and a message")
                await call("POST", "/admin/notices", { batchId: f.batchId || null, title: f.title.trim(), body: f.body.trim() })
                toast("Announcement posted")
                setF({ batchId: f.batchId, title: "", body: "" })
                await reload()
              })
            }
          >
            {busy ? "Posting…" : "Post announcement"}
          </Button>
        </aside>
      </div>
    </>
  )
}

// ═════════════════════════════════════════════════════════════════════════
// Website
// ═════════════════════════════════════════════════════════════════════════
interface WebsiteData {
  id: string
  name: string
  slug: string
  logoUrl: string | null
  brandColor: string
  tagline: string | null
  bio: string | null
  subject: string | null
  contactPhone: string | null
  contactEmail: string | null
  address: string | null
  siteJson: SiteContent | null
  url: string
}

/** Edit a list of up to `max` items (highlights, stats, testimonials). */
function ListEditor<T extends Record<string, string | undefined>>({
  items,
  max,
  blank,
  fields,
  onChange,
  addLabel,
}: {
  items: T[]
  max: number
  blank: T
  fields: { key: keyof T & string; label: string; textarea?: boolean; placeholder?: string }[]
  onChange: (next: T[]) => void
  addLabel: string
}) {
  return (
    <div className="form-stack">
      {items.map((item, i) => (
        <div key={i} className="panel form-stack">
          {fields.map((f) => (
            <label key={f.key}>
              {f.label}
              {f.textarea ? (
                <textarea
                  rows={3}
                  placeholder={f.placeholder}
                  value={item[f.key] ?? ""}
                  onChange={(e) => onChange(items.map((x, j) => (j === i ? { ...x, [f.key]: e.target.value } : x)))}
                />
              ) : (
                <input
                  placeholder={f.placeholder}
                  value={item[f.key] ?? ""}
                  onChange={(e) => onChange(items.map((x, j) => (j === i ? { ...x, [f.key]: e.target.value } : x)))}
                />
              )}
            </label>
          ))}
          <Button variant="ghost" icon="Trash2" onClick={() => onChange(items.filter((_, j) => j !== i))}>
            Remove
          </Button>
        </div>
      ))}
      {items.length < max && (
        <Button variant="secondary" icon="Plus" onClick={() => onChange([...items, { ...blank }])}>
          {addLabel}
        </Button>
      )}
    </div>
  )
}

/** Upload a logo (PNG, JPG, WebP or GIF). Shown on the website and student app once you publish. */
function LogoField({ value, onChange }: { value: string | null; onChange: (v: string | null) => void }) {
  const slug = useTenantSlug()!
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  return (
    <div className="logo-field">
      <span className="field-label">Logo</span>
      <div>
        {value ? <img src={value} alt="Your logo" className="logo-preview" /> : <span className="logo-preview empty">No logo</span>}
        <span className="row-actions">
          <label className="btn btn-secondary">
            {busy ? "Uploading…" : value ? "Change logo" : "Upload logo"}
            <input
              type="file"
              accept={ACCEPT_IMAGES}
              hidden
              disabled={busy}
              onChange={async (e) => {
                const file = e.target.files?.[0]
                e.target.value = ""
                if (!file) return
                setBusy(true)
                setErr(null)
                try {
                  const r = await uploadFile(slug, file, "branding")
                  onChange(r.publicUrl ?? null)
                } catch (x) {
                  setErr(errorMessage(x))
                } finally {
                  setBusy(false)
                }
              }}
            />
          </label>
          {value && (
            <Button variant="ghost" onClick={() => onChange(null)}>
              Remove
            </Button>
          )}
        </span>
      </div>
      <small className="inline-note">Square image, at least 256 × 256 px. Press “Publish changes” to show it.</small>
      {err && <small className="field-error">{err}</small>}
    </div>
  )
}

export function AdminWebsite() {
  const { toast } = useApp()
  const call = useTenantCall()
  const { data, error, loading } = useTenantData<{ website: WebsiteData }>("/admin/website")
  const [tab, setTab] = useState<"brand" | "hero" | "about" | "results" | "contact">("brand")
  const [f, setF] = useState<WebsiteData | null>(null)
  const { busy, error: saveError, run } = useAction()
  useEffect(() => {
    if (data) setF(data.website)
  }, [data])
  if (loading && !f) return <p className="loading-line">Loading…</p>
  if (error || !f) return <EmptyState icon="TriangleAlert" title="Couldn’t load your website" text={error ?? ""} />
  const set = <K extends keyof WebsiteData>(k: K, v: WebsiteData[K]) => setF({ ...f, [k]: v })
  const site: SiteContent = f.siteJson ?? {}
  const setSite = (patch: Partial<SiteContent>) => setF({ ...f, siteJson: { ...site, ...patch } })
  const link = siteUrl(f.slug)

  return (
    <>
      <PageHeader
        eyebrow="Your public site"
        title="Website"
        description="Customise what visitors see on your website."
        action={
          <>
            <a href={link} target="_blank" rel="noreferrer" className="btn btn-secondary">
              Preview site <Icon name="ExternalLink" size={15} />
            </a>
            <Button
              icon="CloudUpload"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  await call("PATCH", "/admin/website", {
                    name: f.name.trim(),
                    logoUrl: f.logoUrl ?? null,
                    brandColor: f.brandColor,
                    tagline: f.tagline?.trim() || null,
                    bio: f.bio?.trim() || null,
                    subject: f.subject?.trim() || null,
                    contactPhone: f.contactPhone?.trim() || null,
                    contactEmail: f.contactEmail?.trim() || null,
                    address: f.address?.trim() || null,
                    siteJson: f.siteJson ?? {},
                  })
                  toast("Website changes published")
                })
              }
            >
              {busy ? "Publishing…" : "Publish changes"}
            </Button>
          </>
        }
      />
      {saveError && <small className="field-error">{saveError}</small>}
      <div className="website-editor">
        <aside className="panel editor-menu">
          {(
            [
              ["brand", "Palette", "Branding"],
              ["hero", "PanelsTopLeft", "Hero section"],
              ["about", "UserRound", "About"],
              ["results", "Award", "Results"],
              ["contact", "Contact", "Contact details"],
            ] as const
          ).map(([k, icon, label]) => (
            <button key={k} className={tab === k ? "active" : ""} onClick={() => setTab(k)}>
              <Icon name={icon} />
              {label}
              <Icon name="ChevronRight" />
            </button>
          ))}
          <Link to="/admin/batches">
            <Icon name="BookOpen" />
            Courses (batches)
            <Icon name="ChevronRight" />
          </Link>
        </aside>
        <section className="panel form-panel form-stack">
          {tab === "brand" && (
            <>
              <h2>Brand identity</h2>
              <p>Your brand is applied across the public site and student app.</p>
              <label>
                Display name
                <input value={f.name} onChange={(e) => set("name", e.target.value)} />
              </label>
              <label>
                Brand colour
                <div className="color-input">
                  <input type="color" value={f.brandColor} onChange={(e) => set("brandColor", e.target.value)} />
                  <input value={f.brandColor} onChange={(e) => set("brandColor", e.target.value)} />
                </div>
              </label>
              <LogoField value={f.logoUrl} onChange={(v) => setF({ ...f, logoUrl: v })} />
            </>
          )}
          {tab === "hero" && (
            <>
              <h2>Hero section</h2>
              <p>The first thing visitors read. Put a line break in the headline to colour the second line.</p>
              <label>
                Badge (optional)
                <input value={site.hero?.badge ?? ""} placeholder="Admissions open for 2026" onChange={(e) => setSite({ hero: { ...site.hero, badge: e.target.value } })} />
              </label>
              <label>
                Headline
                <textarea
                  rows={2}
                  value={site.hero?.headline ?? ""}
                  placeholder={"Build strong concepts.\nScore with confidence."}
                  onChange={(e) => setSite({ hero: { ...site.hero, headline: e.target.value } })}
                />
              </label>
              <label>
                Tagline
                <input value={f.tagline ?? ""} placeholder="Clear concepts. Confident students." onChange={(e) => set("tagline", e.target.value)} />
              </label>
              <label>
                What you teach
                <input value={f.subject ?? ""} placeholder="Mathematics, Classes 9–10" onChange={(e) => set("subject", e.target.value)} />
              </label>
            </>
          )}
          {tab === "about" && (
            <>
              <h2>About</h2>
              <label>
                Section heading
                <textarea
                  rows={2}
                  value={site.about?.heading ?? ""}
                  placeholder={"More than a class.\nA complete learning system."}
                  onChange={(e) => setSite({ about: { ...site.about, heading: e.target.value } })}
                />
              </label>
              <label>
                Introduction
                <textarea rows={3} value={site.about?.intro ?? ""} onChange={(e) => setSite({ about: { ...site.about, intro: e.target.value } })} />
              </label>
              <label>
                About you (shown on your teacher card)
                <textarea rows={4} value={f.bio ?? ""} onChange={(e) => set("bio", e.target.value)} />
              </label>
              <div className="two-col">
                <label>
                  Teaching experience
                  <input placeholder="e.g. 8+ years" value={site.experience ?? ""} onChange={(e) => setSite({ experience: e.target.value })} />
                </label>
                <label>
                  Students taught
                  <input placeholder="e.g. 500+" value={site.studentsTaught ?? ""} onChange={(e) => setSite({ studentsTaught: e.target.value })} />
                </label>
              </div>
              <h3>What makes your classes different (up to 3)</h3>
              <ListEditor
                items={site.about?.highlights ?? []}
                max={3}
                blank={{ title: "", text: "" }}
                addLabel="Add highlight"
                fields={[
                  { key: "title", label: "Title", placeholder: "Weekly tests" },
                  { key: "text", label: "Short description", placeholder: "Build accuracy and exam confidence." },
                ]}
                onChange={(highlights) => setSite({ about: { ...site.about, highlights } })}
              />
            </>
          )}
          {tab === "results" && (
            <>
              <h2>Results</h2>
              <p>This section only appears once you add a result or a testimonial.</p>
              <label>
                Section heading
                <textarea
                  rows={2}
                  value={site.results?.heading ?? ""}
                  placeholder={"Progress you can see.\nConfidence they can feel."}
                  onChange={(e) => setSite({ results: { ...site.results, heading: e.target.value } })}
                />
              </label>
              <h3>Results (up to 3)</h3>
              <ListEditor
                items={site.results?.stats ?? []}
                max={3}
                blank={{ value: "", label: "" }}
                addLabel="Add result"
                fields={[
                  { key: "value", label: "Number", placeholder: "96%" },
                  { key: "label", label: "What it means", placeholder: "Highest score in Class 10 boards" },
                ]}
                onChange={(stats) => setSite({ results: { ...site.results, stats } })}
              />
              <h3>Testimonials (up to 3)</h3>
              <ListEditor
                items={site.results?.testimonials ?? []}
                max={3}
                blank={{ quote: "", name: "", role: "" }}
                addLabel="Add testimonial"
                fields={[
                  { key: "quote", label: "What they said", textarea: true },
                  { key: "name", label: "Name", placeholder: "Riya’s mother" },
                  { key: "role", label: "Who they are (optional)", placeholder: "Parent of Class 10 student" },
                ]}
                onChange={(testimonials) => setSite({ results: { ...site.results, testimonials } })}
              />
            </>
          )}
          {tab === "contact" && (
            <>
              <h2>Contact details</h2>
              <label>
                Phone
                <input value={f.contactPhone ?? ""} onChange={(e) => set("contactPhone", e.target.value)} />
              </label>
              <label>
                Email
                <input type="email" value={f.contactEmail ?? ""} onChange={(e) => set("contactEmail", e.target.value)} />
              </label>
              <label>
                Address / area
                <input value={f.address ?? ""} onChange={(e) => set("address", e.target.value)} />
              </label>
              <label>
                WhatsApp number (optional)
                <input inputMode="numeric" placeholder="98765 43210" value={site.contact?.whatsapp ?? ""} onChange={(e) => setSite({ contact: { ...site.contact, whatsapp: e.target.value } })} />
              </label>
              <label>
                Call-to-action heading
                <textarea
                  rows={2}
                  value={site.contact?.heading ?? ""}
                  placeholder={"Ready to make the next\nexam your best one?"}
                  onChange={(e) => setSite({ contact: { ...site.contact, heading: e.target.value } })}
                />
              </label>
              <label>
                Call-to-action text
                <input value={site.contact?.text ?? ""} placeholder="Join an upcoming batch or get in touch." onChange={(e) => setSite({ contact: { ...site.contact, text: e.target.value } })} />
              </label>
            </>
          )}
          <div className="domain-preview">
            <Icon name="Globe2" />
            <div>
              <small>YOUR SITE</small>
              <strong>{displayUrl(link)}</strong>
            </div>
            <Badge tone="success">Live</Badge>
          </div>
        </section>
        <section className="site-mini-preview" style={{ ["--brand" as string]: f.brandColor }}>
          <div className="browser-bar">
            <i />
            <i />
            <i />
            <span>{displayUrl(link)}</span>
          </div>
          <div>
            <span className="teacher-monogram">{initialsOf(f.name)}</span>
            <nav>About &nbsp; Courses &nbsp; Results</nav>
            <h2>{f.name}</h2>
            <p>{f.tagline || f.subject || "Add a tagline in Hero section"}</p>
            <span className="mini-button">Join a batch →</span>
          </div>
        </section>
      </div>
    </>
  )
}

// ═════════════════════════════════════════════════════════════════════════
// Settings
// ═════════════════════════════════════════════════════════════════════════
interface SettingsData {
  name: string
  slug: string
  plan: "free" | "pro" | "premium"
  status: string
  settings: {
    feeDueDay: number
    reminderDaysBefore: number
    remindOnDueDate: boolean
    reminderChannel: "whatsapp" | "sms"
    autoApproveJoins: boolean
    receiptPrefix: string
    upiId?: string
  }
  limits: { maxStudents: number | null; maxBatches: number | null; customDomain: boolean; whatsappReminders: boolean; onlinePayments: boolean }
}
interface DomainRow {
  id: string
  domain: string
  status: "requested" | "verified" | "active" | "failed" | "disabled"
  isPrimary: boolean
  sslStatus: string
  problem: string | null
  dns: { zone?: string; records: { type: string; name: string; host?: string; value: string; purpose: string }[]; notes: string[] } | null
}

export function AdminSettings() {
  const { toast, login, session } = useApp()
  const call = useTenantCall()
  type SettingsTab = "profile" | "fees" | "payments" | "email" | "storage" | "domain" | "plan"
  const [tab, setTab] = useState<SettingsTab>(() => {
    const t = new URLSearchParams(window.location.search).get("tab")
    return (["profile", "fees", "payments", "email", "storage", "domain", "plan"] as const).includes(t as SettingsTab) ? (t as SettingsTab) : "profile"
  })
  const me = useTenantData<{ user: { name: string; email: string | null; phone: string } }>("/auth/me")
  const settings = useTenantData<SettingsData>("/admin/settings")
  const domains = useTenantData<{ appUrl: string; items: DomainRow[] }>("/admin/domains")
  const [profile, setProfile] = useState({ name: "", email: "" })
  const [s, setS] = useState<SettingsData["settings"] | null>(null)
  const [newDomain, setNewDomain] = useState("")
  const { busy, error, run } = useAction()

  useEffect(() => {
    if (me.data) setProfile({ name: me.data.user.name, email: me.data.user.email ?? "" })
  }, [me.data])
  useEffect(() => {
    if (settings.data) setS(settings.data.settings)
  }, [settings.data])

  const plan = settings.data?.plan
  const limits = settings.data?.limits

  return (
    <>
      <PageHeader eyebrow="Workspace" title="Settings" description="Manage your profile, fees, domain and plan." />
      <div className="settings-layout">
        <aside className="settings-nav">
          {(
            [
              ["profile", "Profile"],
              ["fees", "Fees & joining"],
              ["payments", "Payments"],
              ["email", "Email"],
              ["storage", "Storage"],
              ["domain", "Domain"],
              ["plan", "Plan"],
            ] as const
          ).map(([k, label]) => (
            <button key={k} className={tab === k ? "active" : ""} onClick={() => setTab(k)}>
              {label}
            </button>
          ))}
        </aside>
        <div>
          {error && <small className="field-error">{error}</small>}
          {tab === "profile" && (
            <section className="panel form-panel">
              <div className="panel-header">
                <div>
                  <h2>Your profile</h2>
                  <p>Your sign-in details</p>
                </div>
                <Button
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      await api("PATCH", "/me/profile", { name: profile.name.trim(), email: profile.email.trim() || null })
                      if (session) login(session.role, profile.name.trim(), session.slug)
                      toast("Profile saved")
                    })
                  }
                >
                  Save changes
                </Button>
              </div>
              <div className="form-grid">
                <label>
                  Full name
                  <input value={profile.name} onChange={(e) => setProfile({ ...profile, name: e.target.value })} />
                </label>
                <label>
                  Phone (sign-in)
                  <input value={me.data?.user.phone ?? ""} disabled />
                </label>
                <label>
                  Email
                  <input type="email" value={profile.email} onChange={(e) => setProfile({ ...profile, email: e.target.value })} />
                </label>
              </div>
            </section>
          )}

          {tab === "payments" && <PaymentsPanel instituteName={settings.data?.name ?? ""} />}
          {tab === "storage" && <StoragePanel />}
          {tab === "email" && <EmailSettingsPanel defaultTestTo={profile.email} instituteName={settings.data?.name ?? ""} />}

          {tab === "fees" && s && (
            <section className="panel form-panel">
              <div className="panel-header">
                <div>
                  <h2>Fees & joining</h2>
                  <p>How invoices, reminders and join requests work</p>
                </div>
                <Button
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      const { upiId, ...rest } = s
                      await call("PATCH", "/admin/settings", { ...rest, ...(upiId ? { upiId } : {}) })
                      toast("Settings saved")
                    })
                  }
                >
                  Save changes
                </Button>
              </div>
              <div className="form-grid">
                <label>
                  Fee due day (each month)
                  <input type="number" min={1} max={28} value={s.feeDueDay} onChange={(e) => setS({ ...s, feeDueDay: Number(e.target.value) })} />
                </label>
                <label>
                  Remind days before due
                  <input type="number" min={0} max={15} value={s.reminderDaysBefore} onChange={(e) => setS({ ...s, reminderDaysBefore: Number(e.target.value) })} />
                </label>
                <label>
                  Receipt prefix
                  <input value={s.receiptPrefix} onChange={(e) => setS({ ...s, receiptPrefix: e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, "") })} />
                </label>
                <label>
                  Your UPI ID (optional)
                  <input placeholder="name@bank" value={s.upiId ?? ""} onChange={(e) => setS({ ...s, upiId: e.target.value })} />
                </label>
                <label className="check-line full-field">
                  <input type="checkbox" checked={s.remindOnDueDate} onChange={(e) => setS({ ...s, remindOnDueDate: e.target.checked })} /> Also remind on the due date
                </label>
                <label className="check-line full-field">
                  <input type="checkbox" checked={s.autoApproveJoins} onChange={(e) => setS({ ...s, autoApproveJoins: e.target.checked })} /> Approve
                  student sign-ups automatically
                </label>
              </div>
              {limits && !limits.whatsappReminders && <p className="inline-note">WhatsApp reminders need the Pro plan.</p>}
            </section>
          )}

          {tab === "domain" && (
            <section className="panel domain-settings-card form-stack">
              <div className="panel-header">
                <div>
                  <h2>Domains</h2>
                  <p>Your website address, and an optional custom domain</p>
                </div>
              </div>
              <div className="domain-row">
                <span className="stat-icon stat-brand">
                  <Icon name="Globe2" />
                </span>
                <div>
                  <small>CLASSORA LINK</small>
                  <strong>{settings.data ? displayUrl(siteUrl(settings.data.slug)) : "…"}</strong>
                </div>
                <Badge tone="success">Live</Badge>
              </div>
              {domains.data?.items.map((d) => (
                <div key={d.id} className="form-stack">
                  <div className="domain-row">
                    <span className="stat-icon stat-brand">
                      <Icon name="Globe" />
                    </span>
                    <div>
                      <small>CUSTOM DOMAIN</small>
                      <strong>{d.domain}</strong>
                    </div>
                    <Badge tone={d.status === "active" ? "success" : d.status === "failed" ? "danger" : "warning"}>
                      {d.isPrimary ? "Primary" : d.status === "active" ? "Active" : d.status === "verified" ? "Securing (SSL)" : d.status === "failed" ? "Failed" : "Waiting for DNS"}
                    </Badge>
                    <span className="row-actions">
                      {d.status !== "active" && (
                        <Button
                          variant="secondary"
                          disabled={busy}
                          onClick={() =>
                            run(async () => {
                              await call("POST", `/admin/domains/${d.id}/verify`)
                              await domains.reload()
                            })
                          }
                        >
                          Check now
                        </Button>
                      )}
                      {d.status === "active" && !d.isPrimary && (
                        <Button
                          variant="secondary"
                          onClick={() =>
                            run(async () => {
                              await call("POST", `/admin/domains/${d.id}/primary`)
                              await domains.reload()
                            })
                          }
                        >
                          Make primary
                        </Button>
                      )}
                      <button
                        className="icon-button"
                        aria-label={`Remove ${d.domain}`}
                        onClick={() => {
                          if (!window.confirm(`Disconnect ${d.domain}?`)) return
                          void run(async () => {
                            await call("DELETE", `/admin/domains/${d.id}`)
                            await domains.reload()
                          })
                        }}
                      >
                        <Icon name="Trash2" />
                      </button>
                    </span>
                  </div>
                  {d.problem && <small className={d.status === "verified" ? "inline-note" : "field-error"}>{d.problem}</small>}
                  {d.dns && (
                    <div className="data-table">
                      {d.dns.records.map((r) => (
                        <div className="table-row" key={`${r.type}-${r.name}-${r.value}`}>
                          <span>
                            <strong>{r.type}</strong>
                          </span>
                          <span>
                            <code>{r.host ?? r.name}</code>
                            {r.host && r.host !== r.name && <small className="dns-fullname">= {r.name}</small>}
                          </span>
                          <span>
                            <code>{r.value}</code>
                          </span>
                          <span className="inline-note">{r.purpose}</span>
                        </div>
                      ))}
                      <small className="inline-note">
                        In your DNS panel’s “Host” field type only the short part shown (like <code>{d.dns.records[0]?.host ?? "@"}</code>), not the full name.
                      </small>
                    </div>
                  )}
                </div>
              ))}
              {limits?.customDomain ? (
                <div className="custom-domain-form">
                  <label>
                    Connect a custom domain
                    <div>
                      <input placeholder="e.g. rahulclasses.in" value={newDomain} onChange={(e) => setNewDomain(e.target.value)} />
                      <Button
                        variant="secondary"
                        disabled={busy || !newDomain.trim()}
                        onClick={() =>
                          run(async () => {
                            await call("POST", "/admin/domains", { domain: newDomain.trim(), includeWww: true })
                            setNewDomain("")
                            toast("Domain added — create the DNS records shown")
                            await domains.reload()
                          })
                        }
                      >
                        Add domain
                      </Button>
                    </div>
                  </label>
                  <p>We’ll show the exact DNS records to add. Our team can set them up for you.</p>
                </div>
              ) : (
                <p className="inline-note">Custom domains are available on the Pro plan.</p>
              )}
            </section>
          )}

          {tab === "plan" && settings.data && limits && (
            <section className="panel plan-card">
              <div>
                <Badge tone="brand">{plan === "free" ? "FREE PLAN" : plan === "pro" ? "PRO PLAN" : "PREMIUM PLAN"}</Badge>
                <h2>{plan === "free" ? "Free" : plan === "pro" ? "Pro" : "Premium"}</h2>
                <p>Contact Classora to change your plan.</p>
              </div>
              <div>
                <span>
                  <Icon name="Check" />
                  {limits.maxStudents ? `Up to ${limits.maxStudents} active students` : "Unlimited students"}
                </span>
                <span>
                  <Icon name="Check" />
                  {limits.maxBatches ? `Up to ${limits.maxBatches} batches` : "Unlimited batches"}
                </span>
                <span>
                  <Icon name={limits.customDomain ? "Check" : "X"} />
                  Custom domain
                </span>
                <span>
                  <Icon name={limits.whatsappReminders ? "Check" : "X"} />
                  WhatsApp fee reminders
                </span>
                <span>
                  <Icon name={limits.onlinePayments ? "Check" : "X"} />
                  Online fee payments
                </span>
              </div>
            </section>
          )}
        </div>
      </div>
    </>
  )
}
