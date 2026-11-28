/**
 * Owner only (/:slug/admin/team): the institute's teachers and staff, what each
 * may do (permissions) and which batches they work with. Enforced on the server
 * (/admin/staff); this page only edits it.
 */
import { useState } from "react"
import type { Permission } from "./data"
import { Drawer, Loadable, initialsOf, colorOf, useAction, useTenantCall, useTenantData, type Paged } from "./portal"
import { Avatar, Badge, Button, Icon, PageHeader, useApp } from "./ui"

interface TeamMember {
  membershipId: string
  user: { id: string; name: string; phone: string | null; email: string | null }
  role: "teacher" | "staff"
  title: string | null
  status: "active" | "blocked"
  isOwner: boolean
  permissions: Permission[]
  customPermissions: boolean
  allBatches: boolean
  batches: { id: string; name: string }[]
}
interface Meta {
  permissions: { key: Permission; label: string }[]
  presets: { key: string; label: string; role: "teacher" | "staff"; description: string; permissions: Permission[] }[]
  canAddTeachers: boolean
}

const SHORT: Record<Permission, string> = {
  "students.view": "See students",
  "students.manage": "Manage students",
  "batches.manage": "Batches",
  "attendance.mark": "Attendance",
  "fees.manage": "Fees",
  "tests.manage": "Tests",
  "materials.manage": "Materials",
  "notices.manage": "Notices",
  "questions.manage": "Question bank",
  "exams.manage": "Online exams",
}

export function AdminTeam() {
  const call = useTenantCall()
  const { toast } = useApp()
  const team = useTenantData<{ items: TeamMember[]; canAddTeachers: boolean }>("/admin/staff")
  const meta = useTenantData<Meta>("/admin/staff/meta")
  const [editing, setEditing] = useState<TeamMember | "new" | null>(null)
  const action = useAction()

  return (
    <>
      <PageHeader
        eyebrow="Institute"
        title="Team"
        description={
          team.data?.canAddTeachers
            ? "Add teachers and staff, choose what each person can do, and which batches they work with."
            : "Add staff such as a question setter or front office. Coaching centres can also add teachers."
        }
        action={
          <Button icon="UserPlus" onClick={() => setEditing("new")} disabled={!meta.data}>
            Add member
          </Button>
        }
      />
      {action.error && <p className="field-error">{action.error}</p>}
      <Loadable loading={team.loading} error={team.error} empty={false}>
        <div className="team-list">
          {team.data?.items.map((m) => (
            <article key={m.membershipId} className={`team-card ${m.status === "blocked" ? "blocked" : ""}`}>
              <Avatar initials={initialsOf(m.user.name || m.user.email || "?")} color={colorOf(m.user.id)} />
              <div className="team-main">
                <strong>
                  {m.user.name || m.user.email}{" "}
                  <Badge tone={m.isOwner ? "brand" : m.role === "teacher" ? "success" : "neutral"}>{m.isOwner ? "Owner" : m.title || (m.role === "teacher" ? "Teacher" : "Staff")}</Badge>
                  {m.status === "blocked" && <Badge tone="danger">Blocked</Badge>}
                </strong>
                <small>{[m.user.email, m.user.phone].filter(Boolean).join(" · ")}</small>
                <div className="perm-chips">
                  {m.isOwner ? (
                    <span>Everything</span>
                  ) : m.permissions.length ? (
                    m.permissions.map((p) => <span key={p}>{SHORT[p]}</span>)
                  ) : (
                    <span>No permissions</span>
                  )}
                </div>
                <small>
                  <Icon name="Layers3" size={13} /> {m.allBatches ? "All batches" : m.batches.length ? m.batches.map((b) => b.name).join(", ") : "No batches assigned"}
                </small>
              </div>
              {!m.isOwner && (
                <span className="row-actions">
                  <Button variant="secondary" icon="Pencil" onClick={() => setEditing(m)}>
                    Edit
                  </Button>
                  <button
                    className="icon-button"
                    aria-label={m.status === "blocked" ? "Unblock" : "Block"}
                    title={m.status === "blocked" ? "Unblock" : "Block (keeps their settings)"}
                    onClick={() =>
                      action.run(async () => {
                        await call("PATCH", `/admin/staff/${m.membershipId}`, { status: m.status === "blocked" ? "active" : "blocked" })
                        toast(m.status === "blocked" ? "Unblocked" : "Blocked")
                        await team.reload()
                      })
                    }
                  >
                    <Icon name={m.status === "blocked" ? "Unlock" : "Ban"} size={15} />
                  </button>
                  <button
                    className="icon-button"
                    aria-label="Remove"
                    onClick={() =>
                      action.run(async () => {
                        if (!window.confirm(`Remove ${m.user.name || m.user.email} from your team? They lose access right away.`)) return
                        await call("POST", `/admin/staff/${m.membershipId}/remove`)
                        toast("Removed from the team")
                        await team.reload()
                      })
                    }
                  >
                    <Icon name="Trash2" size={15} />
                  </button>
                </span>
              )}
            </article>
          ))}
        </div>
      </Loadable>
      {editing && meta.data && (
        <MemberDrawer
          meta={meta.data}
          member={editing === "new" ? undefined : editing}
          onClose={() => setEditing(null)}
          onDone={() => {
            setEditing(null)
            void team.reload()
          }}
        />
      )}
    </>
  )
}

function MemberDrawer({ meta, member, onClose, onDone }: { meta: Meta; member?: TeamMember; onClose: () => void; onDone: () => void }) {
  const call = useTenantCall()
  const { toast } = useApp()
  const { busy, error, run } = useAction()
  const batches = useTenantData<Paged<{ id: string; name: string }>>("/admin/batches?status=active&limit=100")
  const firstPreset = meta.presets.find((p) => meta.canAddTeachers || p.role === "staff")!
  const [f, setF] = useState({
    phone: "",
    name: "",
    email: "",
    role: member?.role ?? firstPreset.role,
    preset: member ? "" : firstPreset.key,
    title: member?.title ?? (member ? "" : firstPreset.label),
    permissions: new Set<Permission>(member?.permissions ?? firstPreset.permissions),
    allBatches: member?.allBatches ?? false,
    batchIds: new Set(member?.batches.map((b) => b.id) ?? []),
  })
  const applyPreset = (key: string) => {
    const p = meta.presets.find((x) => x.key === key)
    if (!p) return setF({ ...f, preset: "" })
    setF({ ...f, preset: key, role: member ? f.role : p.role, title: p.label, permissions: new Set(p.permissions) })
  }
  const toggle = <T,>(set: Set<T>, v: T) => {
    const n = new Set(set)
    if (n.has(v)) n.delete(v)
    else n.add(v)
    return n
  }

  return (
    <Drawer
      title={member ? `Edit ${member.user.name || member.user.email}` : "Add team member"}
      subtitle={member ? undefined : "They sign in at the Classora login page with this email."}
      onClose={onClose}
      busy={busy}
      error={error}
      submitLabel={member ? "Save changes" : "Add member"}
      onSubmit={() =>
        run(async () => {
          const common = {
            title: f.title.trim() || null,
            permissions: [...f.permissions],
            allBatches: f.allBatches,
            batchIds: f.allBatches ? [] : [...f.batchIds],
          }
          if (member) await call("PATCH", `/admin/staff/${member.membershipId}`, common)
          else
            await call("POST", "/admin/staff", {
              ...common,
              email: f.email.trim(),
              ...(f.phone.trim() ? { phone: f.phone.trim() } : {}),
              name: f.name.trim(),
              role: f.role,
            })
          toast(member ? "Saved" : `${f.name.trim()} added`)
          onDone()
        })
      }
    >
      {!member && (
        <div className="two-col">
          <label>
            Name
            <input required maxLength={120} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          </label>
          <label>
            Email (used to sign in)
            <input required type="email" maxLength={191} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
          </label>
        </div>
      )}
      {!member && (
        <label>
          Contact number (optional)
          <input inputMode="tel" placeholder="98xxxxxxxx" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />
        </label>
      )}
      <label>
        Start from a role
        <select value={f.preset} onChange={(e) => applyPreset(e.target.value)}>
          <option value="">Custom</option>
          {meta.presets
            .filter((p) => (member ? p.role === member.role : meta.canAddTeachers || p.role === "staff"))
            .map((p) => (
              <option key={p.key} value={p.key}>
                {p.label}
              </option>
            ))}
        </select>
      </label>
      {f.preset && <small className="inline-note">{meta.presets.find((p) => p.key === f.preset)?.description}</small>}
      {!meta.canAddTeachers && !member && (
        <small className="inline-note">Teachers can be added by coaching centres. Ask Classora support to switch your institute to a coaching centre.</small>
      )}
      <label>
        Job title (shown in the team list)
        <input maxLength={60} placeholder="e.g. Physics teacher, Question setter" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
      </label>
      <fieldset className="check-group">
        <legend>What they can do</legend>
        {meta.permissions.map((p) => (
          <label className="check-line" key={p.key}>
            <input type="checkbox" checked={f.permissions.has(p.key)} onChange={() => setF({ ...f, preset: "", permissions: toggle(f.permissions, p.key) })} /> {p.label}
          </label>
        ))}
        <small className="inline-note">Only you (the owner) can manage the team, website, domains and settings.</small>
      </fieldset>
      <fieldset className="check-group">
        <legend>Batches they work with</legend>
        <label className="check-line">
          <input type="checkbox" checked={f.allBatches} onChange={(e) => setF({ ...f, allBatches: e.target.checked })} /> All batches (including new ones)
        </label>
        {!f.allBatches &&
          batches.data?.items.map((b) => (
            <label className="check-line" key={b.id}>
              <input type="checkbox" checked={f.batchIds.has(b.id)} onChange={() => setF({ ...f, batchIds: toggle(f.batchIds, b.id) })} /> {b.name}
            </label>
          ))}
        {!f.allBatches && batches.data?.items.length === 0 && <small className="inline-note">No batches yet.</small>}
        <small className="inline-note">Attendance, tests and online exams are limited to these batches.</small>
      </fieldset>
    </Drawer>
  )
}
