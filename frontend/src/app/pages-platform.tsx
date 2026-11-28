import { useEffect, useState, type FormEvent } from "react"
import { Link } from "react-router"
import {
  approveTeacher,
  changeOwnerPassword,
  daysLeft,
  extendSubscription,
  formatDate,
  markPaid,
  planPrices,
  rejectTeacher,
  setTeacherDomains,
  deleteInstitute,
  setInstituteKind,
  setTeacherPlan,
  setTeacherStatus,
  slugify,
  timeAgo,
  updateOwner,
  updateSettings,
  usePlatform,
  validateSubdomain,
  type PlanName,
  type TeacherAccount,
  type TeacherStatus,
} from "./platform-store"
import { APP_HOST, displayUrl, errorMessage, siteUrl } from "./api"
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

const statusTone: Record<TeacherStatus, "neutral" | "success" | "warning" | "brand" | "danger"> =
  {
    pending: "warning",
    trial: "brand",
    active: "success",
    suspended: "danger",
    rejected: "neutral",
  }

const initials = (name: string) =>
  name
    .split(" ")
    .map((part) => part[0])
    .join("")
    .slice(0, 2)

const rupees = (value: number) => `₹${value.toLocaleString("en-IN")}`
const plans: PlanName[] = ["Trial", "Pro", "Institute"]

function mrr(teachers: TeacherAccount[]) {
  return teachers
    .filter((item) => item.status === "active")
    .reduce((sum, item) => sum + planPrices[item.plan], 0)
}

export function PlatformTeachers() {
  const { teachers } = usePlatform()
  const { toast } = useApp()
  const [query, setQuery] = useState("")
  const [filter, setFilter] = useState<"all" | TeacherStatus>("all")
  const [selected, setSelected] = useState<string | null>(null)

  const pending = teachers.filter((item) => item.status === "pending").length
  const live = teachers.filter(
    (item) => item.status === "active" || item.status === "trial",
  )
  const rows = teachers.filter((item) => {
    const text = `${item.name} ${item.brand} ${item.email} ${item.subdomain}`
    return (
      (filter === "all" || item.status === filter) &&
      text.toLowerCase().includes(query.toLowerCase())
    )
  })

  return (
    <>
      <PageHeader
        eyebrow="Platform console"
        title="Teachers"
        description="Every teacher workspace on Classora, in one place."
        action={
          <>
            <Button
              variant="secondary"
              icon="Link2"
              onClick={() => {
                navigator.clipboard?.writeText(
                  `${window.location.origin}/teacher-signup`,
                )
                toast("Teacher registration link copied")
              }}
            >
              Copy invite link
            </Button>
            <Link to="/platform/approvals" className="btn btn-primary">
              Review requests{pending > 0 ? ` (${pending})` : ""}
            </Link>
          </>
        }
      />
      <div className="quick-stats admin-stats">
        <StatCard
          label="Live workspaces"
          value={String(live.length)}
          detail="Active and on trial"
          icon="School"
          tone="brand"
        />
        <StatCard
          label="Awaiting approval"
          value={String(pending)}
          detail="New teacher requests"
          icon="UserCheck"
          tone="warning"
        />
        <StatCard
          label="Monthly revenue"
          value={rupees(mrr(teachers))}
          detail="From paid subscriptions"
          icon="TrendingUp"
          tone="success"
        />
        <StatCard
          label="Students on platform"
          value={teachers
            .reduce((sum, item) => sum + item.students, 0)
            .toLocaleString("en-IN")}
          detail="Across all teachers"
          icon="Users"
          tone="info"
        />
      </div>

      <div className="filter-row">
        {([
          "all",
          "active",
          "trial",
          "pending",
          "suspended",
          "rejected",
        ] as const).map((item) => (
          <button
            key={item}
            className={filter === item ? "active" : ""}
            onClick={() => setFilter(item)}
          >
            {item === "all" ? "All" : item[0].toUpperCase() + item.slice(1)}
            <span>
              {item === "all"
                ? teachers.length
                : teachers.filter((row) => row.status === item).length}
            </span>
          </button>
        ))}
      </div>

      <section className="panel table-panel">
        <div className="toolbar">
          <div className="search-box">
            <Icon name="Search" />
            <input
              placeholder="Search by name, brand, email or subdomain"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
        </div>
        {rows.length === 0 ? (
          <EmptyState
            icon="SearchX"
            title="No teachers found"
            text="Try a different search or status filter."
          />
        ) : (
          <div className="data-table platform-table">
            <div className="table-row table-head">
              <span>Teacher</span>
              <span>Website</span>
              <span>Plan</span>
              <span>Students</span>
              <span>Status</span>
              <span></span>
            </div>
            {rows.map((item) => (
              <div className="table-row" key={item.id}>
                <span className="student-cell">
                  <Avatar initials={initials(item.name)} />
                  <span>
                    <strong>{item.name}</strong>
                    <small>
                      {item.brand} · {item.kind === "coaching_center" ? "Coaching centre" : "Individual"}
                    </small>
                  </span>
                </span>
                <span>
                  {item.status === "pending" || item.status === "rejected"
                    ? "Not assigned"
                    : item.customDomain && item.customDomainStatus === "active"
                      ? item.customDomain
                      : <a href={siteUrl(item.subdomain)} target="_blank" rel="noreferrer">{displayUrl(siteUrl(item.subdomain))}</a>}
                </span>
                <Badge tone={item.plan === "Pro" ? "brand" : "neutral"}>
                  {item.plan}
                </Badge>
                <span>{item.students}</span>
                <Badge tone={statusTone[item.status]}>{item.status}</Badge>
                <Button
                  variant="secondary"
                  onClick={() => setSelected(item.id)}
                >
                  Manage
                </Button>
              </div>
            ))}
          </div>
        )}
      </section>
      {selected && (
        <TeacherDrawer id={selected} onClose={() => setSelected(null)} />
      )}
    </>
  )
}

interface DrawerProps {
  id: string
  onClose: () => void
}

function TeacherDrawer({ id, onClose }: DrawerProps) {
  const { teachers } = usePlatform()
  const { toast } = useApp()
  const teacher = teachers.find((item) => item.id === id)
  const [subdomain, setSubdomain] = useState(teacher?.subdomain ?? "")
  const [custom, setCustom] = useState(teacher?.customDomain ?? "")
  if (!teacher) return null
  const error = subdomain ? validateSubdomain(subdomain, id) : null
  const approved = teacher.status !== "pending" && teacher.status !== "rejected"
  const left = daysLeft(teacher.renewsOn)

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside className="drawer" onClick={(event) => event.stopPropagation()}>
        <div className="drawer-head">
          <Avatar initials={initials(teacher.name)} size="lg" />
          <div>
            <h2>{teacher.name}</h2>
            <p>{teacher.brand}</p>
            <Badge tone={statusTone[teacher.status]}>{teacher.status}</Badge>{" "}
            <Badge tone="brand">{teacher.kind === "coaching_center" ? "Coaching centre" : "Individual teacher"}</Badge>
            <p>
              <button
                className="btn btn-ghost"
                onClick={() => void setInstituteKind(teacher.id, teacher.kind === "coaching_center" ? "individual" : "coaching_center")}
              >
                {teacher.kind === "coaching_center" ? "Change to individual teacher" : "Change to coaching centre"}
              </button>
            </p>
          </div>
          <button className="icon-button" onClick={onClose} aria-label="Close">
            <Icon name="X" />
          </button>
        </div>

        <div className="drawer-body">
          <div className="detail-list">
            <span>
              <small>Email</small>
              <strong>{teacher.email}</strong>
            </span>
            <span>
              <small>Phone</small>
              <strong>{teacher.phone}</strong>
            </span>
            <span>
              <small>Teaches</small>
              <strong>{teacher.subject}</strong>
            </span>
            <span>
              <small>Joined</small>
              <strong>{formatDate(teacher.joinedOn)}</strong>
            </span>
          </div>

          {teacher.status === "pending" ? (
            <div className="drawer-section">
              <h3>Awaiting your approval</h3>
              <p>
                Review this request from the Approvals page to assign a
                subdomain and plan.
              </p>
              <Link to="/platform/approvals" className="btn btn-primary">
                Open approvals
              </Link>
            </div>
          ) : (
            <>
              <div className="drawer-section">
                <h3>Website address</h3>
                <label>
                  Website link
                  <div className="subdomain-input">
                    <span className="url-prefix">{APP_HOST}/</span>
                    <input
                      value={subdomain}
                      disabled={!approved}
                      onChange={(event) =>
                        setSubdomain(slugify(event.target.value))
                      }
                    />
                  </div>
                </label>
                {error && <small className="field-error">{error}</small>}
                <label>
                  Custom domain
                  <input
                    value={custom}
                    disabled={!approved}
                    placeholder="e.g. rahulclasses.in"
                    onChange={(event) => setCustom(event.target.value.trim())}
                  />
                  {teacher?.customDomain && teacher.customDomain === custom && (
                    <small className={teacher.customDomainStatus === "active" ? "field-ok" : "field-error"}>
                      {teacher.customDomainStatus === "active"
                        ? "Live"
                        : `Status: ${teacher.customDomainStatus} — waiting for DNS`}
                    </small>
                  )}
                </label>
                <Button
                  variant="secondary"
                  onClick={async () => {
                    if (error || !subdomain) return
                    if (await setTeacherDomains(id, subdomain, custom))
                      toast("Website address updated")
                  }}
                >
                  Save address
                </Button>
              </div>

              <div className="drawer-section">
                <h3>Subscription</h3>
                <div className="sub-summary">
                  <span>
                    <small>Plan</small>
                    <select
                      value={teacher.plan}
                      onChange={(event) => {
                        setTeacherPlan(id, event.target.value as PlanName)
                        toast(`Plan changed to ${event.target.value}`)
                      }}
                    >
                      {plans.map((plan) => (
                        <option key={plan}>{plan}</option>
                      ))}
                    </select>
                  </span>
                  <span>
                    <small>{left < 0 ? "Expired" : "Renews"}</small>
                    <strong>{formatDate(teacher.renewsOn)}</strong>
                    <em className={left < 0 ? "text-danger" : ""}>
                      {left < 0 ? `${-left} days ago` : `in ${left} days`}
                    </em>
                  </span>
                </div>
                <div className="drawer-actions">
                  <Button
                    variant="secondary"
                    icon="CalendarPlus"
                    onClick={() => {
                      extendSubscription(id, 30)
                      toast("Extended by 30 days")
                    }}
                  >
                    +30 days
                  </Button>
                  <Button
                    variant="secondary"
                    icon="IndianRupee"
                    onClick={() => {
                      markPaid(id)
                      toast("Payment recorded")
                    }}
                  >
                    Mark paid
                  </Button>
                </div>
              </div>

              <div className="drawer-section">
                <h3>Account access</h3>
                <p>
                  {teacher.status === "suspended"
                    ? "This workspace is currently offline. Students see a maintenance page."
                    : "Suspending takes the website and student app offline immediately."}
                </p>
                {teacher.status === "suspended" ? (
                  <Button
                    icon="PlayCircle"
                    onClick={() => {
                      setTeacherStatus(id, "active")
                      toast("Workspace reactivated")
                    }}
                  >
                    Reactivate workspace
                  </Button>
                ) : (
                  <Button
                    variant="danger"
                    icon="PauseCircle"
                    onClick={() => {
                      setTeacherStatus(id, "suspended")
                      toast("Workspace suspended")
                    }}
                  >
                    Suspend workspace
                  </Button>
                )}
              </div>
            </>
          )}
          <DeleteInstituteSection id={teacher.id} name={teacher.brand} slug={teacher.subdomain} students={teacher.students} onDeleted={onClose} />
        </div>
      </aside>
    </div>
  )
}

/**
 * Danger zone: permanent deletion. Two steps: open the section, then type the exact
 * link name. The button stays disabled until it matches.
 */
function DeleteInstituteSection({ id, name, slug, students, onDeleted }: { id: string; name: string; slug: string; students: number; onDeleted: () => void }) {
  const { toast } = useApp()
  const [open, setOpen] = useState(false)
  const [typed, setTyped] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const matches = typed.trim().toLowerCase() === slug.toLowerCase()
  return (
    <div className="drawer-section danger-zone">
      <h3>Delete permanently</h3>
      {!open ? (
        <>
          <p>Removes this institute and everything in it. This can’t be undone.</p>
          <Button variant="secondary" icon="Trash2" onClick={() => setOpen(true)}>
            Delete institute…
          </Button>
        </>
      ) : (
        <>
          <p>
            <strong>This deletes {name} forever</strong>: its website and custom domain, {students} active student{students === 1 ? "" : "s"}, batches,
            attendance, fees and payment records, exams and results, question bank, files, team and settings. Student, parent and
            teacher accounts that belong only to this institute are deleted too. People who also study or teach elsewhere keep their
            accounts. There is no undo and no backup in Classora.
          </p>
          <label>
            Type <code>{slug}</code> to confirm
            <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
          </label>
          {error && <small className="field-error">{error}</small>}
          <div className="row-actions">
            <Button
              variant="danger"
              icon="Trash2"
              disabled={!matches || busy}
              onClick={async () => {
                setBusy(true)
                setError(null)
                try {
                  const r = await deleteInstitute(id, typed.trim())
                  toast(`${r.tenant.name} deleted · ${r.usersDeleted} account${r.usersDeleted === 1 ? "" : "s"} removed`)
                  onDeleted()
                } catch (e) {
                  setError(errorMessage(e))
                } finally {
                  setBusy(false)
                }
              }}
            >
              {busy ? "Deleting…" : "Delete permanently"}
            </Button>
            <Button variant="ghost" onClick={() => { setOpen(false); setTyped("") }} disabled={busy}>
              Cancel
            </Button>
          </div>
        </>
      )}
    </div>
  )
}

export function PlatformApprovals() {
  const { teachers, log, settings } = usePlatform()
  const pending = teachers.filter((item) => item.status === "pending")
  const reviewed = log
    .filter((item) => item.kind === "approval" && item.icon !== "UserPlus")
    .slice(0, 4)
  return (
    <>
      <PageHeader
        eyebrow="Onboarding"
        title="Approvals"
        description="Approve a teacher to give them a live website on their own subdomain."
      />
      {pending.length === 0 ? (
        <section className="panel">
          <EmptyState
            icon="CircleCheckBig"
            title="All caught up"
            text="There are no teacher requests waiting for review."
          />
        </section>
      ) : (
        <div className="approval-cards">
          {pending.map((item) => (
            <ApprovalCard
              key={item.id}
              teacher={item}
              trialDays={settings.trialDays}
            />
          ))}
        </div>
      )}
      {reviewed.length > 0 && (
        <section className="panel recent-reviews">
          <h2>Recent decisions</h2>
          <div className="timeline">
            {reviewed.map((entry) => (
              <div key={entry.id}>
                <i />
                <span>
                  <strong>{entry.text}</strong>
                  <small>{timeAgo(entry.at)}</small>
                </span>
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  )
}

function ApprovalCard({
  teacher,
  trialDays,
}: {
  teacher: TeacherAccount
  trialDays: number
}) {
  const { toast } = useApp()
  const [subdomain, setSubdomain] = useState(
    teacher.subdomain || slugify(teacher.brand),
  )
  const [plan, setPlan] = useState<PlanName>("Trial")
  const [busy, setBusy] = useState(false)
  const error = validateSubdomain(subdomain, teacher.id)
  return (
    <article className="approval-card">
      <div className="approval-top">
        <Avatar initials={initials(teacher.name)} size="md" />
        <div>
          <h3>{teacher.brand}</h3>
          <p>
            {teacher.name} · {teacher.subject}
          </p>
          <Badge tone="brand">{teacher.kind === "coaching_center" ? "Coaching centre" : "Individual teacher"}</Badge>
        </div>
        <Badge tone="warning">Pending</Badge>
      </div>
      <div className="approval-meta">
        <span>
          <Icon name="Mail" size={14} />
          {teacher.email}
        </span>
        <span>
          <Icon name="Phone" size={14} />
          {teacher.phone}
        </span>
        <span>
          <Icon name="Clock3" size={14} />
          Requested {timeAgo(teacher.joinedOn)}
        </span>
      </div>
      <div className="approval-form">
        <label>
          Website link
          <div className="subdomain-input">
            <span className="url-prefix">{APP_HOST}/</span>
            <input
              value={subdomain}
              onChange={(event) => setSubdomain(slugify(event.target.value))}
            />
          </div>
          {error ? (
            <small className="field-error">{error}</small>
          ) : (
            <small className="field-ok">Available</small>
          )}
        </label>
        <label>
          Starting plan
          <select
            value={plan}
            onChange={(event) => setPlan(event.target.value as PlanName)}
          >
            <option value="Trial">{`Free trial (${trialDays} days)`}</option>
            <option value="Pro">{`Pro · ${rupees(planPrices.Pro)}/mo`}</option>
            <option value="Institute">{`Institute · ${rupees(planPrices.Institute)}/mo`}</option>
          </select>
        </label>
      </div>
      <div className="approval-actions">
        <Button
          icon="BadgeCheck"
          disabled={busy}
          onClick={async () => {
            if (error) return
            setBusy(true)
            if (await approveTeacher(teacher.id, subdomain, plan))
              toast(`${displayUrl(siteUrl(subdomain))} is now live`)
            setBusy(false)
          }}
        >
          Approve and create website
        </Button>
        <Button
          variant="secondary"
          disabled={busy}
          onClick={async () => {
            const reason = window.prompt(
              "Reason for declining (the teacher will see this):",
              "Please add more details about your classes.",
            )
            if (reason === null) return
            setBusy(true)
            if (await rejectTeacher(teacher.id, reason.trim().length >= 3 ? reason.trim() : undefined))
              toast("Request declined")
            setBusy(false)
          }}
        >
          Decline
        </Button>
      </div>
    </article>
  )
}

export function PlatformSubscriptions() {
  const { teachers } = usePlatform()
  const { toast } = useApp()
  const accounts = teachers.filter(
    (item) => item.status !== "pending" && item.status !== "rejected",
  )
  const expiring = accounts.filter(
    (item) => daysLeft(item.renewsOn) >= 0 && daysLeft(item.renewsOn) <= 7,
  ).length
  const overdue = accounts.filter(
    (item) => daysLeft(item.renewsOn) < 0 && item.plan !== "Trial",
  ).length
  return (
    <>
      <PageHeader
        eyebrow="Billing"
        title="Subscriptions"
        description="Control every teacher’s plan, renewal date and payment status manually."
      />
      <div className="quick-stats admin-stats">
        <StatCard
          label="Monthly recurring revenue"
          value={rupees(mrr(teachers))}
          detail="Active paid plans"
          icon="TrendingUp"
          tone="success"
        />
        <StatCard
          label="Annualised"
          value={rupees(mrr(teachers) * 12)}
          detail="At current MRR"
          icon="ChartNoAxesCombined"
          tone="brand"
        />
        <StatCard
          label="Renewing in 7 days"
          value={String(expiring)}
          detail="Follow up soon"
          icon="CalendarClock"
          tone="warning"
        />
        <StatCard
          label="Overdue"
          value={String(overdue)}
          detail="Past renewal date"
          icon="TriangleAlert"
          tone="info"
        />
      </div>
      <section className="panel table-panel">
        <div className="data-table subscription-table">
          <div className="table-row table-head">
            <span>Teacher</span>
            <span>Plan</span>
            <span>Renewal</span>
            <span>Payment</span>
            <span>Actions</span>
          </div>
          {accounts.map((item) => {
            const left = daysLeft(item.renewsOn)
            return (
              <div className="table-row" key={item.id}>
                <span className="student-cell">
                  <Avatar initials={initials(item.name)} />
                  <span>
                    <strong>{item.name}</strong>
                    <small>{APP_HOST}/{item.subdomain}</small>
                  </span>
                </span>
                <select
                  value={item.plan}
                  onChange={(event) => {
                    setTeacherPlan(item.id, event.target.value as PlanName)
                    toast(`${item.name} moved to ${event.target.value}`)
                  }}
                >
                  {plans.map((plan) => (
                    <option key={plan}>{plan}</option>
                  ))}
                </select>
                <span>
                  <strong>{formatDate(item.renewsOn)}</strong>
                  <small className={left < 0 ? "text-danger" : ""}>
                    {left < 0 ? `Expired ${-left}d ago` : `in ${left} days`}
                  </small>
                </span>
                <Badge
                  tone={
                    item.status === "suspended"
                      ? "danger"
                      : item.plan === "Trial"
                        ? "brand"
                        : item.paid
                          ? "success"
                          : "warning"
                  }
                >
                  {item.status === "suspended"
                    ? "Suspended"
                    : item.plan === "Trial"
                      ? "Trial"
                      : item.paid
                        ? "Paid"
                        : "Unpaid"}
                </Badge>
                <span className="row-actions">
                  <button
                    className="icon-button"
                    title="Extend by 30 days"
                    onClick={() => {
                      extendSubscription(item.id, 30)
                      toast("Extended by 30 days")
                    }}
                  >
                    <Icon name="CalendarPlus" size={16} />
                  </button>
                  <button
                    className="icon-button"
                    title="Mark as paid"
                    onClick={() => {
                      markPaid(item.id)
                      toast(`Payment recorded for ${item.name}`)
                    }}
                  >
                    <Icon name="IndianRupee" size={16} />
                  </button>
                  <button
                    className="icon-button"
                    title={
                      item.status === "suspended" ? "Reactivate" : "Suspend"
                    }
                    onClick={() => {
                      setTeacherStatus(
                        item.id,
                        item.status === "suspended" ? "active" : "suspended",
                      )
                      toast(
                        item.status === "suspended"
                          ? "Workspace reactivated"
                          : "Workspace suspended",
                      )
                    }}
                  >
                    <Icon
                      name={
                        item.status === "suspended"
                          ? "PlayCircle"
                          : "PauseCircle"
                      }
                      size={16}
                    />
                  </button>
                </span>
              </div>
            )
          })}
        </div>
      </section>
    </>
  )
}

export function PlatformActivity() {
  const { log } = usePlatform()
  return (
    <>
      <PageHeader
        eyebrow="Audit"
        title="Activity"
        description="A record of approvals, billing changes and security events."
      />
      <section className="panel">
        {log.length === 0 ? (
          <EmptyState
            icon="History"
            title="No activity yet"
            text="Actions you take will appear here."
          />
        ) : (
          <div className="activity-list">
            {log.map((entry) => (
              <div key={entry.id}>
                <span className={`activity-icon kind-${entry.kind}`}>
                  <Icon name={entry.icon} size={16} />
                </span>
                <p>
                  <strong>{entry.text}</strong>
                  <small>{entry.kind}</small>
                </p>
                <time>{timeAgo(entry.at)}</time>
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  )
}

function strength(value: string) {
  let score = 0
  if (value.length >= 8) score++
  if (/[A-Z]/.test(value) && /[a-z]/.test(value)) score++
  if (/\d/.test(value)) score++
  if (/[^A-Za-z0-9]/.test(value)) score++
  return score
}

export function PlatformSettings() {
  const { owner, settings } = usePlatform()
  const { toast } = useApp()
  const [name, setName] = useState(owner.name)
  const [email, setEmail] = useState(owner.email)
  // Owner loads from the server after first render; fill the form once it arrives.
  useEffect(() => {
    setName((v) => v || owner.name)
    setEmail((v) => v || owner.email)
  }, [owner.name, owner.email])
  const [current, setCurrent] = useState("")
  const [next, setNext] = useState("")
  const [confirm, setConfirm] = useState("")
  const [error, setError] = useState("")
  const [show, setShow] = useState(false)
  const score = strength(next)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (next.length < 8)
      return setError("New password must be at least 8 characters.")
    if (score < 3)
      return setError(
        "Add upper and lower case letters, a number and a symbol.",
      )
    if (next !== confirm) return setError("The new passwords don’t match.")
    const result = await changeOwnerPassword(current, next)
    if (result) return setError(result)
    setError("")
    setCurrent("")
    setNext("")
    setConfirm("")
    toast("Password updated")
  }

  return (
    <>
      <PageHeader
        eyebrow="Account"
        title="Settings"
        description="Your owner profile, security and platform defaults."
      />
      <div className="settings-stack">
        <section className="panel form-panel">
          <div className="panel-header">
            <div>
              <h2>Owner profile</h2>
              <p>Shown in the console and on billing emails</p>
            </div>
            <Button
              onClick={async () => {
                if (await updateOwner(name, email)) toast("Profile saved")
              }}
            >
              Save changes
            </Button>
          </div>
          <div className="form-grid">
            <label>
              Full name
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <label>
              Email address
              <input
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </label>
          </div>
        </section>

        <section className="panel form-panel">
          <div className="panel-header">
            <div>
              <h2>Change password</h2>
              <p>Use a strong password you don’t use anywhere else</p>
            </div>
          </div>
          <form className="password-form" onSubmit={submit}>
            <label>
              Current password
              <input
                type={show ? "text" : "password"}
                autoComplete="current-password"
                required
                value={current}
                onChange={(event) => setCurrent(event.target.value)}
              />
            </label>
            <label>
              New password
              <input
                type={show ? "text" : "password"}
                autoComplete="new-password"
                required
                value={next}
                onChange={(event) => setNext(event.target.value)}
              />
            </label>
            <div className="strength">
              <i className={score > 0 ? `s${score}` : ""} />
              <i className={score > 1 ? `s${score}` : ""} />
              <i className={score > 2 ? `s${score}` : ""} />
              <i className={score > 3 ? `s${score}` : ""} />
              <small>
                {
                  ["Enter a password", "Weak", "Fair", "Good", "Strong"][
                    next ? score : 0
                  ]
                }
              </small>
            </div>
            <label>
              Confirm new password
              <input
                type={show ? "text" : "password"}
                autoComplete="new-password"
                required
                value={confirm}
                onChange={(event) => setConfirm(event.target.value)}
              />
            </label>
            <label className="check-row">
              <input
                type="checkbox"
                checked={show}
                onChange={(event) => setShow(event.target.checked)}
              />
              Show passwords
            </label>
            {error && <small className="field-error">{error}</small>}
            <small className="demo-hint">
              Demo current password: Classora@123
            </small>
            <Button type="submit" icon="KeyRound">
              Update password
            </Button>
          </form>
        </section>

        <section className="panel form-panel">
          <div className="panel-header">
            <div>
              <h2>Not available yet</h2>
              <p>Shown so nobody relies on a setting that doesn’t work</p>
            </div>
          </div>
          <ul className="plain-list">
            <li>
              <strong>Free-trial length and automatic suspension of overdue accounts</strong> need platform billing (subscriptions charged
              by Classora). Until then, suspend an institute by hand from Teachers.
            </li>
            <li>
              <strong>Two-factor sign-in for super admins</strong> is planned. Use a long, unique password meanwhile.
            </li>
          </ul>
        </section>
      </div>
    </>
  )
}

export function PlatformPlans() {
  return (
    <>
      <PageHeader
        eyebrow="Subscriptions"
        title="Plans & pricing"
        description="Manage plans available to teacher workspaces."
        action={<Button icon="Plus">Create plan</Button>}
      />
      <div className="platform-plan-grid">
        <div className="panel">
          <Badge>STARTER</Badge>
          <h2>
            ₹399 <small>/month</small>
          </h2>
          <p>For independent tutors getting started.</p>
          <ul>
            <li>
              <Icon name="Check" />
              Up to 75 students
            </li>
            <li>
              <Icon name="Check" />
              Public teacher website
            </li>
            <li>
              <Icon name="Check" />
              Attendance and fees
            </li>
          </ul>
          <Button variant="secondary">Edit plan</Button>
        </div>
        <div className="panel featured">
          <Badge tone="brand">MOST POPULAR</Badge>
          <h2>
            ₹999 <small>/month</small>
          </h2>
          <p>For growing coaching businesses.</p>
          <ul>
            <li>
              <Icon name="Check" />
              Up to 300 students
            </li>
            <li>
              <Icon name="Check" />
              Custom domain & branding
            </li>
            <li>
              <Icon name="Check" />
              WhatsApp reminders
            </li>
          </ul>
          <Button>Edit plan</Button>
        </div>
        <div className="panel">
          <Badge>INSTITUTE</Badge>
          <h2>
            ₹2,499 <small>/month</small>
          </h2>
          <p>For multi-teacher institutes.</p>
          <ul>
            <li>
              <Icon name="Check" />
              Unlimited students
            </li>
            <li>
              <Icon name="Check" />
              Multiple staff accounts
            </li>
            <li>
              <Icon name="Check" />
              Priority support
            </li>
          </ul>
          <Button variant="secondary">Edit plan</Button>
        </div>
      </div>
    </>
  )
}
