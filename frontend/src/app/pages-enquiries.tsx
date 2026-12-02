/**
 * Admin → Enquiries: people who filled in the enquiry form on the institute's website.
 */
import { useState } from "react"
import { Badge, Button, EmptyState, Icon, PageHeader, useAdminAccess, useApp } from "./ui"
import { timeAgo, useTenantCall, useTenantData } from "./portal"
import { errorMessage } from "./api"

type Status = "new" | "contacted" | "closed"
interface Enquiry {
  id: string
  name: string
  phone: string
  email: string | null
  studentClass: string | null
  interest: string | null
  message: string | null
  source: string | null
  status: Status
  note: string | null
  createdAt: string
}

const LABEL: Record<Status, string> = { new: "New", contacted: "Contacted", closed: "Closed" }
const TONE: Record<Status, "warning" | "brand" | "neutral"> = { new: "warning", contacted: "brand", closed: "neutral" }
const digits = (p: string) => p.replace(/[^\d]/g, "")

export function AdminEnquiries() {
  const { toast } = useApp()
  const call = useTenantCall()
  const { can } = useAdminAccess()
  const canManage = can("students.manage")
  const [status, setStatus] = useState<"" | Status>("new")
  const q = status ? `?status=${status}&limit=100` : "?limit=100"
  const { data, error, loading, reload } = useTenantData<{ items: Enquiry[]; total: number; counts: Partial<Record<Status, number>> }>(`/admin/enquiries${q}`)
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<string | null>(null)

  const update = async (e: Enquiry, patch: { status?: Status; note?: string | null }) => {
    setBusy(e.id)
    try {
      await call("PATCH", `/admin/enquiries/${e.id}`, patch)
      toast(patch.status ? `Marked as ${LABEL[patch.status].toLowerCase()}` : "Note saved")
      await reload()
    } catch (x) {
      toast(errorMessage(x))
    } finally {
      setBusy(null)
    }
  }

  const counts = data?.counts ?? {}
  return (
    <>
      <PageHeader
        eyebrow="Admissions"
        title="Enquiries"
        description="People who asked to be called back from your website. Reply quickly: it wins admissions."
      />
      <div className="segmented enquiry-filter" role="tablist" aria-label="Filter enquiries">
        {([["new", "New"], ["contacted", "Contacted"], ["closed", "Closed"], ["", "All"]] as const).map(([k, l]) => (
          <button key={k || "all"} type="button" role="tab" aria-selected={status === k} className={status === k ? "active" : ""} onClick={() => setStatus(k)}>
            {l}
            {k && counts[k] ? <span className="count-pill">{counts[k]}</span> : null}
          </button>
        ))}
      </div>
      {error && <EmptyState icon="TriangleAlert" title="Couldn’t load enquiries" text={error} />}
      {!error && !loading && data?.items.length === 0 && (
        <EmptyState
          icon="Inbox"
          title={status === "new" ? "No new enquiries" : "Nothing here"}
          text="When someone uses “Enquire now” or the contact form on your website, it shows up here (and is emailed to you if Settings → Email is set up)."
        />
      )}
      <div className="enquiry-list">
        {(data?.items ?? []).map((e) => (
          <article key={e.id} className="panel enquiry-card">
            <header>
              <div>
                <strong>{e.name}</strong>
                <small>
                  {timeAgo(e.createdAt)}
                  {e.source ? ` · from ${e.source === "home" ? "home page" : e.source}` : ""}
                </small>
              </div>
              <Badge tone={TONE[e.status]}>{LABEL[e.status]}</Badge>
            </header>
            <dl className="enquiry-facts">
              {e.studentClass && (
                <div>
                  <dt>Class</dt>
                  <dd>{e.studentClass}</dd>
                </div>
              )}
              {e.interest && (
                <div>
                  <dt>Interested in</dt>
                  <dd>{e.interest}</dd>
                </div>
              )}
              {e.email && (
                <div>
                  <dt>Email</dt>
                  <dd>
                    <a href={`mailto:${e.email}`}>{e.email}</a>
                  </dd>
                </div>
              )}
            </dl>
            {e.message && <p className="enquiry-message">“{e.message}”</p>}
            <div className="row-actions">
              <a className="btn btn-primary" href={`tel:${e.phone.replace(/[^\d+]/g, "")}`}>
                <Icon name="Phone" size={15} /> Call {e.phone}
              </a>
              <a className="btn btn-secondary" href={`https://wa.me/${digits(e.phone).length === 10 ? `91${digits(e.phone)}` : digits(e.phone)}`} target="_blank" rel="noopener noreferrer">
                <Icon name="MessageCircle" size={15} /> WhatsApp
              </a>
              {canManage && e.status !== "contacted" && (
                <Button variant="secondary" disabled={busy === e.id} onClick={() => void update(e, { status: "contacted" })}>
                  Mark contacted
                </Button>
              )}
              {canManage && e.status !== "closed" && (
                <Button variant="ghost" disabled={busy === e.id} onClick={() => void update(e, { status: "closed" })}>
                  Close
                </Button>
              )}
              {canManage && e.status === "closed" && (
                <Button variant="ghost" disabled={busy === e.id} onClick={() => void update(e, { status: "new" })}>
                  Reopen
                </Button>
              )}
            </div>
            {canManage && (
              <div className="enquiry-note">
                <label>
                  <span className="sr-only">Note</span>
                  <input
                    maxLength={500}
                    placeholder="Add a note (e.g. called, visiting Monday)"
                    value={notes[e.id] ?? e.note ?? ""}
                    onChange={(x) => setNotes({ ...notes, [e.id]: x.target.value })}
                  />
                </label>
                {(notes[e.id] ?? e.note ?? "") !== (e.note ?? "") && (
                  <Button variant="secondary" disabled={busy === e.id} onClick={() => void update(e, { note: (notes[e.id] ?? "").trim() || null })}>
                    Save note
                  </Button>
                )}
              </div>
            )}
          </article>
        ))}
      </div>
    </>
  )
}
