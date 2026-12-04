/**
 * Online exams.
 *   Teacher (/:slug/admin/exams…): build papers, publish, monitor, grade, rank.
 *   Student (/:slug/app/exams…):   take timed exams, autosave, see results.
 *
 * The server is the source of truth for time and grading: this UI only shows the
 * deadline the server fixed and never sees answer keys before results are released.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useParams } from "react-router"
import { ApiError, api, downloadFile, errorMessage } from "./api"
import { Drawer, Loadable, fmtDate, useAction, useTenantCall, useTenantData, type Paged } from "./portal"
import { LoadError } from "./pages-app"
import { Link, useNavigate, useTenantSlug } from "./tenant-router"
import { Badge, Button, EmptyState, Icon, PageHeader, StatCard, useAdminAccess, useApp } from "./ui"
import { ImageUpload, MathField, OptionContent, ResponseView } from "./exam-content"
import { MathText } from "./math"

// ── Shapes ──────────────────────────────────────────────────────────────
type QType = "single_choice" | "multiple_choice" | "true_false" | "numeric" | "short_text" | "descriptive"
type Phase = "draft" | "scheduled" | "live" | "ended" | "archived"
type Visibility = "immediate" | "after_close" | "manual"

interface ExamRow {
  id: string
  title: string
  instructions: string | null
  durationMinutes: number
  startsAt: string
  endsAt: string
  status: "draft" | "published" | "closed" | "archived"
  phase: Phase
  totalMarks: number
  questionCount: number
  maxAttempts: number
  resultVisibility: Visibility
  showAnswers: boolean
  passPercent: number | null
  shuffleQuestions: boolean
  shuffleOptions: boolean
  blockCopy: boolean
  requireFullscreen: boolean
  maxAwaySeconds: number | null
  resultsReleasedAt: string | null
  batches: { id: string; name: string }[]
  attemptCount?: number
}

interface Option {
  id: string
  text: string
  imageUrl?: string | null
  correct?: boolean
}

interface TeacherQuestion {
  id: string
  position: number
  type: QType
  text: string
  imageUrl: string | null
  marks: number
  negativeMarks: number
  explanation: string | null
  options?: Option[]
  correct?: boolean
  answer?: number | null
  tolerance?: number
  acceptedAnswers?: string[]
  caseSensitive?: boolean
  partialMarking?: boolean
  bankItemId?: string | null
  // Question bank only
  subject?: string | null
  chapter?: string | null
  difficulty?: "easy" | "medium" | "hard" | null
  tags?: string[]
  usedInExams?: number
}

type Response = { selected: string[] } | { value: number } | { text: string }

interface StudentQuestion {
  id: string
  type: QType
  text: string
  imageUrl: string | null
  marks: number
  negativeMarks: number
  options: Option[] | null
}

interface StudentExam {
  id: string
  title: string
  instructions: string | null
  durationMinutes: number
  startsAt: string
  endsAt: string
  totalMarks: number
  questionCount: number
  maxAttempts: number
  passPercent: number | null
  resultVisibility: Visibility
  blockCopy?: boolean
  requireFullscreen?: boolean
  maxAwaySeconds?: number | null
  phase: Phase
  resultsVisible: boolean
  attemptsUsed?: number
  inProgressAttemptId?: string | null
  bestScore?: number | null
  pendingGrading?: boolean
  canStart?: boolean
}

interface AttemptView {
  exam: StudentExam
  attempt: { id: string; attemptNo: number; status: string; startedAt: string; deadlineAt: string; remainingSeconds: number }
  serverTime: string
  questions: StudentQuestion[]
  responses: Record<string, Response | null>
}

const TYPE_LABEL: Record<QType, string> = {
  single_choice: "Single choice",
  multiple_choice: "Multiple choice",
  true_false: "True / False",
  numeric: "Numeric answer",
  short_text: "Short answer",
  descriptive: "Written answer",
}
const VIS_LABEL: Record<Visibility, string> = {
  immediate: "Right after submitting",
  after_close: "When the exam ends",
  manual: "When I release them",
}

const TZ = "Asia/Kolkata"
const fmtDateTime = (d: string | Date) =>
  new Date(d).toLocaleString("en-IN", { timeZone: TZ, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })
/** ISO → value for <input type="datetime-local"> in the browser's zone. */
const toLocalInput = (iso: string | Date) => {
  const d = new Date(iso)
  const p = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}
const fromLocalInput = (v: string) => new Date(v).toISOString()
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`
const marksText = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0$/, ""))
const clock = (sec: number) => {
  const s = Math.max(0, Math.floor(sec))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = s % 60
  return `${h ? `${h}:` : ""}${String(m).padStart(h ? 2 : 1, "0")}:${String(r).padStart(2, "0")}`
}
/** Full screen is possible here (not on iPhone Safari, which has no page full screen). */
const fullscreenSupported = () => typeof document !== "undefined" && Boolean(document.fullscreenEnabled && document.documentElement.requestFullscreen)
const enterFullscreen = async () => {
  if (!fullscreenSupported() || document.fullscreenElement) return
  try {
    await document.documentElement.requestFullscreen({ navigationUI: "hide" })
  } catch {
    /* refused (e.g. not from a click): the exam screen asks again */
  }
}
const exitFullscreen = () => {
  if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined)
}

const isBlank = (r: Response | null | undefined) =>
  !r || ("selected" in r && r.selected.length === 0) || ("text" in r && r.text.trim() === "") || ("value" in r && Number.isNaN(r.value))

function PhaseBadge({ phase }: { phase: Phase }) {
  const map: Record<Phase, [string, "neutral" | "success" | "warning" | "brand" | "danger"]> = {
    draft: ["Draft", "neutral"],
    scheduled: ["Scheduled", "brand"],
    live: ["Live now", "success"],
    ended: ["Ended", "warning"],
    archived: ["Archived", "neutral"],
  }
  const [label, tone] = map[phase]
  return <Badge tone={tone}>{label}</Badge>
}

/** Renders what a student answered, in words. */

// ═════════════════════════════════════════════════════════════════════════
// Teacher: list
// ═════════════════════════════════════════════════════════════════════════
export function AdminExams() {
  const navigate = useNavigate()
  const [filter, setFilter] = useState<"all" | Phase>("all")
  const [creating, setCreating] = useState(false)
  const { data, error, loading } = useTenantData<Paged<ExamRow>>("/admin/exams?limit=100")
  const items = data?.items ?? []
  const shown = filter === "all" ? items : items.filter((e) => e.phase === filter)
  const count = (k: "all" | Phase) => (k === "all" ? items.length : items.filter((e) => e.phase === k).length)

  return (
    <>
      <PageHeader
        eyebrow="Assessment"
        title="Online exams"
        description="Timed MCQ and written exams that students take on their phone. Auto-graded, ranked, and reviewed."
        action={
          <Button icon="Plus" onClick={() => setCreating(true)}>
            New exam
          </Button>
        }
      />
      <div className="filter-row">
        {(
          [
            ["all", "All"],
            ["live", "Live"],
            ["scheduled", "Scheduled"],
            ["draft", "Drafts"],
            ["ended", "Ended"],
          ] as const
        ).map(([k, label]) => (
          <button key={k} className={filter === k ? "active" : ""} onClick={() => setFilter(k)}>
            {label} <span>{count(k)}</span>
          </button>
        ))}
      </div>
      <Loadable
        loading={loading}
        error={error}
        empty={!loading && shown.length === 0}
        emptyIcon="FileQuestion"
        emptyTitle="No exams here"
        emptyText="Create an exam, add questions, then publish it to your batches."
      >
        <div className="exam-list">
          {shown.map((e) => (
            <Link key={e.id} to={`/admin/exams/${e.id}`} className="exam-row">
              <span className="exam-row-icon">
                <Icon name={e.phase === "live" ? "Timer" : e.phase === "ended" ? "Trophy" : "FileQuestion"} />
              </span>
              <span className="exam-row-main">
                <PhaseBadge phase={e.phase} />
                <strong>{e.title}</strong>
                <small>
                  {e.batches.map((b) => b.name).join(", ") || "No batch"} · {plural(e.questionCount, "question")} · {marksText(e.totalMarks)} marks ·{" "}
                  {e.durationMinutes} min
                </small>
              </span>
              <span className="exam-row-meta">
                <small>WINDOW</small>
                <strong>{fmtDateTime(e.startsAt)}</strong>
                <small>to {fmtDateTime(e.endsAt)}</small>
              </span>
              <span className="exam-row-meta">
                <small>ATTEMPTS</small>
                <strong>{e.attemptCount ?? 0}</strong>
              </span>
              <Icon name="ChevronRight" />
            </Link>
          ))}
        </div>
      </Loadable>
      {creating && (
        <ExamSettingsDrawer
          onClose={() => setCreating(false)}
          onDone={(exam) => {
            setCreating(false)
            navigate(`/admin/exams/${exam.id}`)
          }}
        />
      )}
    </>
  )
}

// ── Create / edit settings ──
function ExamSettingsDrawer({ exam, locked, onClose, onDone }: { exam?: ExamRow; locked?: boolean; onClose: () => void; onDone: (e: ExamRow) => void }) {
  const call = useTenantCall()
  const { toast } = useApp()
  const { busy, error, run } = useAction()
  const batches = useTenantData<Paged<{ id: string; name: string }>>("/admin/batches?limit=100&status=active&scope=mine")
  const start = new Date(Date.now() + 3600_000)
  start.setMinutes(0, 0, 0)
  const [f, setF] = useState({
    title: exam?.title ?? "",
    instructions: exam?.instructions ?? "",
    batchIds: exam?.batches.map((b) => b.id) ?? [],
    startsAt: toLocalInput(exam?.startsAt ?? start),
    endsAt: toLocalInput(exam?.endsAt ?? new Date(start.getTime() + 2 * 3600_000)),
    durationMinutes: String(exam?.durationMinutes ?? 30),
    maxAttempts: String(exam?.maxAttempts ?? 1),
    resultVisibility: exam?.resultVisibility ?? ("after_close" as Visibility),
    passPercent: exam?.passPercent != null ? String(exam.passPercent) : "",
    shuffleQuestions: exam?.shuffleQuestions ?? false,
    shuffleOptions: exam?.shuffleOptions ?? false,
    showAnswers: exam?.showAnswers ?? true,
    blockCopy: exam?.blockCopy ?? true,
    requireFullscreen: exam?.requireFullscreen ?? true,
    maxAwaySeconds: exam ? (exam.maxAwaySeconds == null ? "" : String(exam.maxAwaySeconds)) : "5",
  })
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((s) => ({ ...s, [k]: v }))
  const toggleBatch = (id: string) => set("batchIds", f.batchIds.includes(id) ? f.batchIds.filter((b) => b !== id) : [...f.batchIds, id])

  const submit = () =>
    run(async () => {
      if (!f.batchIds.length) throw new Error("Choose at least one batch")
      const body: Record<string, unknown> = {
        title: f.title.trim(),
        instructions: f.instructions.trim() || null,
        batchIds: f.batchIds,
        endsAt: fromLocalInput(f.endsAt),
        maxAttempts: Number(f.maxAttempts),
        resultVisibility: f.resultVisibility,
        passPercent: f.passPercent ? Number(f.passPercent) : null,
        showAnswers: f.showAnswers,
        blockCopy: f.blockCopy,
        requireFullscreen: f.requireFullscreen,
        maxAwaySeconds: f.maxAwaySeconds === "" ? null : Number(f.maxAwaySeconds),
      }
      if (!locked) {
        Object.assign(body, {
          startsAt: fromLocalInput(f.startsAt),
          durationMinutes: Number(f.durationMinutes),
          shuffleQuestions: f.shuffleQuestions,
          shuffleOptions: f.shuffleOptions,
        })
      }
      const r = exam
        ? await call<{ exam: ExamRow }>("PATCH", `/admin/exams/${exam.id}`, body)
        : await call<{ exam: ExamRow }>("POST", "/admin/exams", body)
      toast(exam ? "Exam updated" : "Exam created. Now add questions.")
      onDone(r.exam)
    })

  return (
    <Drawer
      title={exam ? "Exam settings" : "New online exam"}
      subtitle={locked ? "Students have started: timing and shuffling are locked." : undefined}
      onClose={onClose}
      busy={busy}
      error={error}
      submitLabel={exam ? "Save settings" : "Create exam"}
      onSubmit={submit}
    >
      <label>
        Title
        <input required maxLength={200} placeholder="e.g. Chapter 4 · Quadratic equations" value={f.title} onChange={(e) => set("title", e.target.value)} />
      </label>
      <fieldset className="check-group">
        <legend>Batches who take it</legend>
        {batches.loading && <small className="inline-note">Loading batches…</small>}
        {batches.data?.items.length === 0 && <small className="inline-note">Create a batch first.</small>}
        {batches.data?.items.map((b) => (
          <label className="check-line" key={b.id}>
            <input type="checkbox" checked={f.batchIds.includes(b.id)} onChange={() => toggleBatch(b.id)} /> {b.name}
          </label>
        ))}
      </fieldset>
      <div className="two-col">
        <label>
          Opens at
          <input required type="datetime-local" disabled={locked} value={f.startsAt} onChange={(e) => set("startsAt", e.target.value)} />
        </label>
        <label>
          Closes at
          <input required type="datetime-local" value={f.endsAt} onChange={(e) => set("endsAt", e.target.value)} />
        </label>
      </div>
      <div className="two-col">
        <label>
          Time allowed (minutes)
          <input required type="number" min={1} max={600} disabled={locked} value={f.durationMinutes} onChange={(e) => set("durationMinutes", e.target.value)} />
        </label>
        <label>
          Attempts allowed
          <input required type="number" min={1} max={10} value={f.maxAttempts} onChange={(e) => set("maxAttempts", e.target.value)} />
        </label>
      </div>
      <small className="inline-note">
        Each student gets the full time from when they start, but never past the closing time.
      </small>
      <div className="two-col">
        <label>
          Show results
          <select value={f.resultVisibility} onChange={(e) => set("resultVisibility", e.target.value as Visibility)}>
            {(Object.keys(VIS_LABEL) as Visibility[]).map((v) => (
              <option key={v} value={v}>
                {VIS_LABEL[v]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Pass mark (%)
          <input type="number" min={1} max={100} placeholder="Optional" value={f.passPercent} onChange={(e) => set("passPercent", e.target.value)} />
        </label>
      </div>
      <label className="check-line">
        <input type="checkbox" disabled={locked} checked={f.shuffleQuestions} onChange={(e) => set("shuffleQuestions", e.target.checked)} /> Shuffle question order for each student
      </label>
      <label className="check-line">
        <input type="checkbox" disabled={locked} checked={f.shuffleOptions} onChange={(e) => set("shuffleOptions", e.target.checked)} /> Shuffle answer options
      </label>
      <label className="check-line">
        <input type="checkbox" checked={f.showAnswers} onChange={(e) => set("showAnswers", e.target.checked)} /> Show correct answers and explanations in the result
      </label>
      <fieldset className="check-group">
        <legend>Exam security</legend>
        <label className="check-line">
          <input type="checkbox" checked={f.blockCopy} onChange={(e) => set("blockCopy", e.target.checked)} /> Block copy, paste, right-click and text selection
        </label>
        <label className="check-line">
          <input type="checkbox" checked={f.requireFullscreen} onChange={(e) => set("requireFullscreen", e.target.checked)} /> Full screen (hides the taskbar
          and other windows). Leaving full screen counts as leaving the exam
        </label>
        <label>
          If a student leaves the exam screen
          <select value={f.maxAwaySeconds} onChange={(e) => set("maxAwaySeconds", e.target.value)}>
            <option value="5">End the exam after 5 seconds away</option>
            <option value="10">End the exam after 10 seconds away</option>
            <option value="30">End the exam after 30 seconds away</option>
            <option value="60">End the exam after 1 minute away</option>
            <option value="">Don’t end it, just record it</option>
          </select>
        </label>
        <small className="inline-note">
          Students are warned before they start. On phones, a phone call or screen lock also counts as leaving. iPhones can’t go full
          screen in a browser; there, switching apps is still detected.
        </small>
      </fieldset>
      <label>
        Instructions for students
        <textarea rows={4} maxLength={10000} placeholder="e.g. Each wrong MCQ answer costs 1 mark. Calculators not allowed." value={f.instructions} onChange={(e) => set("instructions", e.target.value)} />
      </label>
    </Drawer>
  )
}

// ═════════════════════════════════════════════════════════════════════════
// Teacher: one exam
// ═════════════════════════════════════════════════════════════════════════
export function AdminExamDetail() {
  const { id } = useParams()
  const navigate = useNavigate()
  const call = useTenantCall()
  const { toast } = useApp()
  const { data, error, loading, reload } = useTenantData<{ exam: ExamRow; questions: TeacherQuestion[]; attemptCount: number }>(`/admin/exams/${id}`)
  const [tab, setTab] = useState<"questions" | "results">("questions")
  const [editing, setEditing] = useState(false)
  const [question, setQuestion] = useState<TeacherQuestion | "new" | null>(null)
  const [importing, setImporting] = useState(false)
  const [picking, setPicking] = useState(false)
  const [uploading, setUploading] = useState(false)
  const action = useAction()

  useEffect(() => {
    if (data && data.attemptCount > 0) setTab((t) => (t === "questions" && data.exam.phase !== "draft" ? "results" : t))
  }, [data?.exam.id]) // eslint-disable-line react-hooks/exhaustive-deps

  if (loading && !data) return <p className="loading-line">Loading…</p>
  if (error || !data) return <EmptyState icon="TriangleAlert" title="Couldn’t load this exam" text={error ?? ""} />
  const { exam, questions, attemptCount } = data
  const locked = attemptCount > 0 || exam.status === "closed"

  const act = (label: string, method: "POST" | "DELETE", path: string, confirmText?: string, after?: () => void) =>
    action.run(async () => {
      if (confirmText && !window.confirm(confirmText)) return
      await call(method, `/admin/exams/${exam.id}${path}`)
      toast(label)
      after ? after() : await reload()
    })

  const move = (index: number, by: -1 | 1) =>
    action.run(async () => {
      const ids = questions.map((q) => q.id)
      const j = index + by
      if (j < 0 || j >= ids.length) return
      ;[ids[index], ids[j]] = [ids[j], ids[index]]
      await call("PUT", `/admin/exams/${exam.id}/questions/order`, { questionIds: ids })
      await reload()
    })

  return (
    <>
      <Link to="/admin/exams" className="back-link">
        <Icon name="ArrowLeft" size={15} /> All exams
      </Link>
      <PageHeader
        eyebrow="Online exam"
        title={exam.title}
        description={`${exam.batches.map((b) => b.name).join(", ")} · ${plural(exam.questionCount, "question")} · ${marksText(exam.totalMarks)} marks · ${exam.durationMinutes} min`}
        action={
          <>
            {exam.status === "draft" && (
              <Button icon="Send" disabled={action.busy} onClick={() => act("Exam published", "POST", "/publish", `Publish to ${exam.batches.map((b) => b.name).join(", ")}? Students will see it.`)}>
                Publish
              </Button>
            )}
            {exam.status === "published" && attemptCount === 0 && (
              <Button variant="secondary" disabled={action.busy} onClick={() => act("Back to draft", "POST", "/unpublish")}>
                Unpublish
              </Button>
            )}
            {exam.status === "published" && (
              <Button variant="secondary" icon="CircleStop" disabled={action.busy} onClick={() => act("Exam closed", "POST", "/close", "End the exam now? Anyone still writing is submitted automatically.")}>
                Close now
              </Button>
            )}
            {exam.status !== "draft" && !exam.resultsReleasedAt && exam.resultVisibility === "manual" && (
              <Button icon="Megaphone" disabled={action.busy} onClick={() => act("Results released", "POST", "/release-results", "Release results to students now?")}>
                Release results
              </Button>
            )}
            <Button variant="secondary" icon="Settings" onClick={() => setEditing(true)} disabled={exam.status === "closed"}>
              Settings
            </Button>
            <Button
              variant="ghost"
              icon="Copy"
              disabled={action.busy}
              onClick={() =>
                action.run(async () => {
                  const r = await call<{ exam: ExamRow }>("POST", `/admin/exams/${exam.id}/duplicate`)
                  toast("Copy created")
                  navigate(`/admin/exams/${r.exam.id}`)
                })
              }
            >
              Duplicate
            </Button>
            <Button variant="ghost" icon="Archive" disabled={action.busy} onClick={() => act("Exam archived", "DELETE", "", "Archive this exam? It disappears for students too.", () => navigate("/admin/exams"))}>
              Archive
            </Button>
          </>
        }
      />
      {action.error && <p className="field-error">{action.error}</p>}
      <div className="exam-facts">
        <span>
          <PhaseBadge phase={exam.phase} />
        </span>
        <span>
          <Icon name="CalendarClock" size={15} /> {fmtDateTime(exam.startsAt)} – {fmtDateTime(exam.endsAt)}
        </span>
        <span>
          <Icon name="Eye" size={15} /> Results: {exam.resultsReleasedAt ? "released" : VIS_LABEL[exam.resultVisibility].toLowerCase()}
        </span>
        <span>
          <Icon name="RotateCcw" size={15} /> {plural(exam.maxAttempts, "attempt")}
        </span>
        {exam.passPercent != null && (
          <span>
            <Icon name="Flag" size={15} /> Pass {exam.passPercent}%
          </span>
        )}
      </div>
      <div className="filter-row">
        <button className={tab === "questions" ? "active" : ""} onClick={() => setTab("questions")}>
          Questions <span>{questions.length}</span>
        </button>
        <button className={tab === "results" ? "active" : ""} onClick={() => setTab("results")} disabled={exam.status === "draft"}>
          Results <span>{attemptCount}</span>
        </button>
      </div>

      {tab === "questions" ? (
        <>
          {locked ? (
            <p className="exam-lock">
              <Icon name="Lock" size={15} /> Students have started this exam, so the questions are locked. Use <strong>Duplicate</strong> to make a new version.
            </p>
          ) : (
            <div className="toolbar">
              <Button icon="Plus" onClick={() => setQuestion("new")}>
                Add question
              </Button>
              <Button variant="secondary" icon="Library" onClick={() => setPicking(true)}>
                From question bank
              </Button>
              <Button variant="secondary" icon="Upload" onClick={() => setUploading(true)}>
                Upload CSV
              </Button>
              <Button variant="ghost" icon="Import" onClick={() => setImporting(true)}>
                Copy from another exam
              </Button>
            </div>
          )}
          {questions.length === 0 ? (
            <EmptyState icon="FileQuestion" title="No questions yet" text="Add MCQs, true/false, numeric, short or written answers." />
          ) : (
            <div className="question-list">
              {questions.map((q, i) => (
                <article key={q.id} className="question-card">
                  <header>
                    <span className="q-number">Q{i + 1}</span>
                    <Badge tone="brand">{TYPE_LABEL[q.type]}</Badge>
                    {q.bankItemId && <Badge>From bank</Badge>}
                    <span className="q-marks">
                      {marksText(q.marks)} marks{q.negativeMarks ? ` · −${marksText(q.negativeMarks)} if wrong` : ""}
                    </span>
                    {!locked && (
                      <span className="row-actions">
                        <button className="icon-button" aria-label="Move up" disabled={i === 0 || action.busy} onClick={() => move(i, -1)}>
                          <Icon name="ArrowUp" size={15} />
                        </button>
                        <button className="icon-button" aria-label="Move down" disabled={i === questions.length - 1 || action.busy} onClick={() => move(i, 1)}>
                          <Icon name="ArrowDown" size={15} />
                        </button>
                        <button className="icon-button" aria-label="Edit" onClick={() => setQuestion(q)}>
                          <Icon name="Pencil" size={15} />
                        </button>
                        <button
                          className="icon-button"
                          aria-label="Delete"
                          onClick={() => act("Question deleted", "DELETE", `/questions/${q.id}`, `Delete question ${i + 1}?`)}
                        >
                          <Icon name="Trash2" size={15} />
                        </button>
                      </span>
                    )}
                  </header>
                  <MathText as="p" className="q-text" text={q.text} />
                  {q.imageUrl && <img className="q-image" src={q.imageUrl} alt="" loading="lazy" />}
                  {q.options && (
                    <ul className="q-options">
                      {q.options.map((o) => (
                        <li key={o.id} className={o.correct ? "correct" : ""}>
                          <Icon name={o.correct ? "CircleCheck" : "Circle"} size={15} /> <OptionContent o={o} />
                        </li>
                      ))}
                    </ul>
                  )}
                  {q.type === "true_false" && <p className="q-answer">Answer: {q.correct ? "True" : "False"}</p>}
                  {q.type === "numeric" && (
                    <p className="q-answer">
                      Answer: {q.answer}
                      {q.tolerance ? ` (± ${q.tolerance})` : ""}
                    </p>
                  )}
                  {q.type === "short_text" && <p className="q-answer">Accepted: {q.acceptedAnswers?.join(" · ")}</p>}
                  {q.type === "descriptive" && <p className="q-answer">You grade this one after students submit.</p>}
                  {q.explanation && <p className="inline-note">Explanation: {q.explanation}</p>}
                </article>
              ))}
            </div>
          )}
        </>
      ) : (
        <ExamResults examId={exam.id} />
      )}

      {editing && (
        <ExamSettingsDrawer
          exam={exam}
          locked={attemptCount > 0}
          onClose={() => setEditing(false)}
          onDone={() => {
            setEditing(false)
            void reload()
          }}
        />
      )}
      {picking && (
        <BankPickerDrawer
          examId={exam.id}
          onClose={() => setPicking(false)}
          onDone={() => {
            setPicking(false)
            void reload()
          }}
        />
      )}
      {uploading && (
        <BulkUploadDrawer
          endpoint={`/admin/exams/${exam.id}/questions/import`}
          onClose={() => setUploading(false)}
          onDone={() => {
            setUploading(false)
            void reload()
          }}
        />
      )}
      {question && (
        <QuestionDrawer
          target={{ kind: "exam", examId: exam.id }}
          question={question === "new" ? undefined : question}
          onClose={() => setQuestion(null)}
          onDone={(again) => {
            if (!again) setQuestion(null)
            void reload()
          }}
        />
      )}
      {importing && (
        <ImportDrawer
          examId={exam.id}
          onClose={() => setImporting(false)}
          onDone={() => {
            setImporting(false)
            void reload()
          }}
        />
      )}
    </>
  )
}

// ── Question editor ──
type OptionDraft = { id?: string; text: string; imageUrl?: string; correct: boolean }

type QuestionTarget = { kind: "exam"; examId: string } | { kind: "bank" }

function QuestionDrawer({
  target,
  question,
  onClose,
  onDone,
}: {
  target: QuestionTarget
  question?: TeacherQuestion
  onClose: () => void
  onDone: (addAnother: boolean) => void
}) {
  const call = useTenantCall()
  const { toast } = useApp()
  const { busy, error, run } = useAction()
  const [type, setType] = useState<QType>(question?.type ?? "single_choice")
  const [text, setText] = useState(question?.text ?? "")
  const [marks, setMarks] = useState(String(question?.marks ?? 1))
  const [negative, setNegative] = useState(String(question?.negativeMarks ?? 0))
  const [explanation, setExplanation] = useState(question?.explanation ?? "")
  const [imageUrl, setImageUrl] = useState(question?.imageUrl ?? "")
  const [options, setOptions] = useState<OptionDraft[]>(
    question?.options?.map((o) => ({ id: o.id, text: o.text, imageUrl: o.imageUrl ?? "", correct: Boolean(o.correct) })) ?? [
      { text: "", correct: true },
      { text: "", correct: false },
      { text: "", correct: false },
      { text: "", correct: false },
    ],
  )
  const [tf, setTf] = useState(question?.correct ?? true)
  const [answer, setAnswer] = useState(question?.answer != null ? String(question.answer) : "")
  const [tolerance, setTolerance] = useState(String(question?.tolerance ?? 0))
  const [accepted, setAccepted] = useState((question?.acceptedAnswers ?? []).join("\n"))
  const [caseSensitive, setCaseSensitive] = useState(question?.caseSensitive ?? false)
  const [partial, setPartial] = useState(question?.partialMarking ?? false)
  const [addAnother, setAddAnother] = useState(false)
  const [meta, setMeta] = useState({ subject: question?.subject ?? "", chapter: question?.chapter ?? "", difficulty: question?.difficulty ?? "" })
  const choice = type === "single_choice" || type === "multiple_choice"
  const bank = target.kind === "bank"

  const setOption = (i: number, patch: Partial<OptionDraft>) =>
    setOptions((os) =>
      os.map((o, k) => {
        if (k === i) return { ...o, ...patch }
        // Single choice: picking one un-picks the rest.
        if (patch.correct && type === "single_choice") return { ...o, correct: false }
        return o
      }),
    )

  const submit = () =>
    run(async () => {
      const base = {
        type,
        text: text.trim(),
        marks: Number(marks),
        negativeMarks: Number(negative || 0),
        explanation: explanation.trim() || null,
        imageUrl: imageUrl.trim() || null,
      }
      let body: Record<string, unknown>
      if (choice) {
        const filled = options.filter((o) => o.text.trim() || o.imageUrl)
        if (filled.length < 2) throw new Error("Add at least two options (text or image)")
        if (!filled.some((o) => o.correct)) throw new Error("Tick the correct option")
        body = {
          ...base,
          options: filled.map((o) => ({ ...(o.id ? { id: o.id } : {}), text: o.text.trim(), imageUrl: o.imageUrl || null, correct: o.correct })),
          ...(type === "multiple_choice" ? { partialMarking: partial } : {}),
        }
      } else if (type === "true_false") body = { ...base, correct: tf }
      else if (type === "numeric") {
        if (answer.trim() === "" || Number.isNaN(Number(answer))) throw new Error("Enter the correct number")
        body = { ...base, answer: Number(answer), tolerance: Number(tolerance || 0) }
      } else if (type === "short_text") {
        const list = accepted.split(/\n/).map((s) => s.trim()).filter(Boolean)
        if (!list.length) throw new Error("Add at least one accepted answer")
        body = { ...base, acceptedAnswers: list, caseSensitive }
      } else body = base

      if (bank) {
        body = { ...body, subject: meta.subject.trim() || null, chapter: meta.chapter.trim() || null, difficulty: meta.difficulty || null }
        if (question) await call("PUT", `/admin/question-bank/${question.id}`, body)
        else await call("POST", "/admin/question-bank", body)
      } else if (question) await call("PUT", `/admin/exams/${target.examId}/questions/${question.id}`, body)
      else await call("POST", `/admin/exams/${target.examId}/questions`, body)
      toast(question ? "Question saved" : "Question added")
      if (addAnother && !question) {
        setText("")
        setExplanation("")
        setImageUrl("")
        setOptions(options.map((_, i) => ({ text: "", imageUrl: "", correct: i === 0 })))
        setAnswer("")
        setAccepted("")
      }
      onDone(addAnother && !question)
    })

  return (
    <Drawer title={question ? "Edit question" : "Add question"} onClose={onClose} busy={busy} error={error} submitLabel={question ? "Save question" : "Add question"} onSubmit={submit}>
      {bank && (
        <div className="two-col">
          <label>
            Subject
            <input maxLength={120} placeholder="e.g. Physics" value={meta.subject} onChange={(e) => setMeta({ ...meta, subject: e.target.value })} />
          </label>
          <label>
            Chapter
            <input maxLength={160} placeholder="e.g. Electricity" value={meta.chapter} onChange={(e) => setMeta({ ...meta, chapter: e.target.value })} />
          </label>
        </div>
      )}
      {bank && (
        <label>
          Difficulty
          <select value={meta.difficulty} onChange={(e) => setMeta({ ...meta, difficulty: e.target.value as typeof meta.difficulty })}>
            <option value="">Not set</option>
            <option value="easy">Easy</option>
            <option value="medium">Medium</option>
            <option value="hard">Hard</option>
          </select>
        </label>
      )}
      <label>
        Question type
        <select value={type} onChange={(e) => setType(e.target.value as QType)}>
          {(Object.keys(TYPE_LABEL) as QType[]).map((t) => (
            <option key={t} value={t}>
              {TYPE_LABEL[t]}
            </option>
          ))}
        </select>
      </label>
      <MathField label="Question" value={text} onChange={setText} rows={4} maxLength={5000} required />
      <ImageUpload label="Question image (optional): diagram, graph, figure" value={imageUrl} onChange={setImageUrl} />
      {choice && (
        <fieldset className="check-group">
          <legend>{type === "single_choice" ? "Options (tick the correct one)" : "Options (tick every correct one)"}</legend>
          {options.map((o, i) => (
            <div className="option-row" key={i}>
              <input
                type={type === "single_choice" ? "radio" : "checkbox"}
                name="correct-option"
                aria-label={`Option ${i + 1} is correct`}
                checked={o.correct}
                onChange={(e) => setOption(i, { correct: e.target.checked })}
              />
              <div className="option-edit">
                <MathField compact label={null} ariaLabel={`Option ${i + 1}`} multiline={false} maxLength={1000} placeholder={o.imageUrl ? `Option ${i + 1} text (optional)` : `Option ${i + 1}`} value={o.text} onChange={(v) => setOption(i, { text: v })} />
                <ImageUpload compact value={o.imageUrl ?? ""} onChange={(v) => setOption(i, { imageUrl: v })} />
              </div>
              <button type="button" className="icon-button" aria-label="Remove option" disabled={options.length <= 2} onClick={() => setOptions(options.filter((_, k) => k !== i))}>
                <Icon name="X" size={15} />
              </button>
            </div>
          ))}
          {options.length < 10 && (
            <Button variant="ghost" icon="Plus" onClick={() => setOptions([...options, { text: "", imageUrl: "", correct: false }])}>
              Add option
            </Button>
          )}
          {type === "multiple_choice" && (
            <label className="check-line">
              <input type="checkbox" checked={partial} onChange={(e) => setPartial(e.target.checked)} /> Partial marks (JEE Advanced style): picking some correct options and no wrong one earns part of the marks
            </label>
          )}
        </fieldset>
      )}
      {type === "true_false" && (
        <fieldset className="check-group">
          <legend>Correct answer</legend>
          <label className="check-line">
            <input type="radio" checked={tf} onChange={() => setTf(true)} /> True
          </label>
          <label className="check-line">
            <input type="radio" checked={!tf} onChange={() => setTf(false)} /> False
          </label>
        </fieldset>
      )}
      {type === "numeric" && (
        <div className="two-col">
          <label>
            Correct answer
            <input required type="number" step="any" value={answer} onChange={(e) => setAnswer(e.target.value)} />
          </label>
          <label>
            Allowed error (±)
            <input type="number" step="any" min={0} value={tolerance} onChange={(e) => setTolerance(e.target.value)} />
          </label>
        </div>
      )}
      {type === "short_text" && (
        <>
          <label>
            Accepted answers (one per line)
            <textarea rows={3} value={accepted} onChange={(e) => setAccepted(e.target.value)} placeholder={"New Delhi\nDelhi"} />
          </label>
          <label className="check-line">
            <input type="checkbox" checked={caseSensitive} onChange={(e) => setCaseSensitive(e.target.checked)} /> Capital letters must match
          </label>
        </>
      )}
      {type === "descriptive" && <small className="inline-note">Students type their answer. You give marks from the Results tab.</small>}
      <div className="two-col">
        <label>
          Marks
          <input required type="number" min={0.25} max={100} step={0.25} value={marks} onChange={(e) => setMarks(e.target.value)} />
        </label>
        <label>
          Minus for a wrong answer
          <input type="number" min={0} max={100} step={0.25} value={negative} onChange={(e) => setNegative(e.target.value)} />
        </label>
      </div>
      <MathField label="Explanation (shown in the result, optional)" value={explanation} onChange={setExplanation} rows={2} maxLength={5000} />
      {!question && (
        <label className="check-line">
          <input type="checkbox" checked={addAnother} onChange={(e) => setAddAnother(e.target.checked)} /> Add another after this one
        </label>
      )}
    </Drawer>
  )
}

function ImportDrawer({ examId, onClose, onDone }: { examId: string; onClose: () => void; onDone: () => void }) {
  const call = useTenantCall()
  const { toast } = useApp()
  const { busy, error, run } = useAction()
  const { data } = useTenantData<Paged<ExamRow>>("/admin/exams?limit=100")
  const others = (data?.items ?? []).filter((e) => e.id !== examId && e.questionCount > 0)
  const [from, setFrom] = useState("")
  return (
    <Drawer
      title="Copy questions"
      subtitle="Questions are added to the end, with their answers."
      onClose={onClose}
      busy={busy}
      error={error}
      submitLabel="Copy questions"
      onSubmit={() =>
        run(async () => {
          if (!from) throw new Error("Pick an exam")
          const r = await call<{ imported: number }>("POST", `/admin/exams/${examId}/questions/import`, { fromExamId: from })
          toast(`${plural(r.imported, "question")} copied`)
          onDone()
        })
      }
    >
      {others.length === 0 ? (
        <p className="inline-note">No other exam has questions yet.</p>
      ) : (
        <label>
          From exam
          <select value={from} onChange={(e) => setFrom(e.target.value)}>
            <option value="">Choose…</option>
            {others.map((e) => (
              <option key={e.id} value={e.id}>
                {e.title} ({plural(e.questionCount, "question")})
              </option>
            ))}
          </select>
        </label>
      )}
    </Drawer>
  )
}

// ── Results & grading ──
interface ResultRow {
  student: { id: string; rollNo: string | null; name: string }
  attempts: number
  inProgress: boolean
  bestAttemptId: string | null
  score: number | null
  percent: number | null
  passed: boolean | null
  rank: number | null
  needsGrading: boolean
  submittedAt: string | null
  timeTakenSeconds: number | null
  autoSubmitted: boolean
  endReason: "submitted" | "time_up" | "left_screen" | "closed" | null
  focusLossCount: number
  totalAwaySeconds: number
}
interface ResultsData {
  exam: ExamRow
  summary: {
    eligible: number
    attempted: number
    notAttempted: number
    inProgress: number
    needsGrading: number
    passed: number | null
    average: number | null
    highest: number | null
    lowest: number | null
    median: number | null
  }
  students: ResultRow[]
  questions: { id: string; position: number; type: QType; text: string; marks: number; answered: number; correct: number; correctPercent: number | null }[]
}

function csvCell(v: unknown) {
  const s = v == null ? "" : String(v)
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

function ExamResults({ examId }: { examId: string }) {
  const { data, error, loading, reload } = useTenantData<ResultsData>(`/admin/exams/${examId}/results`)
  const [reviewing, setReviewing] = useState<string | null>(null)
  if (loading && !data) return <p className="loading-line">Loading results…</p>
  if (error || !data) return <EmptyState icon="TriangleAlert" title="Couldn’t load results" text={error ?? ""} />
  const { summary, students, exam } = data
  const total = exam.totalMarks

  const exportCsv = () => {
    const rows = [
      ["Rank", "Roll no", "Student", "Score", "Out of", "Percent", "Result", "Attempts", "Submitted at", "Time taken (min)", "Ended because", "Left exam screen (times)", "Time away (s)"],
      ...students.map((s) => [
        s.rank ?? "",
        s.student.rollNo ?? "",
        s.student.name,
        s.score ?? "",
        total,
        s.percent ?? "",
        s.score == null ? "Not attempted" : s.needsGrading ? "Grading pending" : s.passed == null ? "" : s.passed ? "Pass" : "Fail",
        s.attempts,
        s.submittedAt ? fmtDateTime(s.submittedAt) : "",
        s.timeTakenSeconds != null ? Math.round(s.timeTakenSeconds / 60) : "",
        s.endReason === "left_screen" ? "Left exam screen" : s.endReason === "time_up" ? "Time up" : s.endReason === "closed" ? "Closed by teacher" : s.endReason ? "Submitted" : "",
        s.focusLossCount,
        s.totalAwaySeconds,
      ]),
    ]
    const blob = new Blob([rows.map((r) => r.map(csvCell).join(",")).join("\n")], { type: "text/csv;charset=utf-8" })
    const a = document.createElement("a")
    a.href = URL.createObjectURL(blob)
    a.download = `${exam.title.replace(/[^\w-]+/g, "_")}_results.csv`
    a.click()
    URL.revokeObjectURL(a.href)
  }

  return (
    <>
      <div className="quick-stats admin-stats">
        <StatCard label="Attempted" value={`${summary.attempted}/${summary.eligible}`} detail={summary.inProgress ? `${summary.inProgress} writing now` : `${summary.notAttempted} not attempted`} icon="Users" tone="brand" />
        <StatCard label="Average" value={summary.average != null ? `${marksText(summary.average)}/${marksText(total)}` : "–"} detail={summary.median != null ? `Median ${marksText(summary.median)}` : "No submissions yet"} icon="ChartNoAxesColumn" tone="info" />
        <StatCard label="Highest" value={summary.highest != null ? marksText(summary.highest) : "–"} detail={summary.lowest != null ? `Lowest ${marksText(summary.lowest)}` : ""} icon="Trophy" tone="success" />
        <StatCard
          label={summary.needsGrading ? "To grade" : "Passed"}
          value={summary.needsGrading ? String(summary.needsGrading) : summary.passed != null ? String(summary.passed) : "–"}
          detail={summary.needsGrading ? "Written answers waiting" : exam.passPercent != null ? `Pass mark ${exam.passPercent}%` : "No pass mark set"}
          icon={summary.needsGrading ? "PenLine" : "BadgeCheck"}
          tone="warning"
        />
      </div>
      <section className="panel table-panel">
        <div className="panel-header">
          <div>
            <h2>Rank list</h2>
            <p>Best attempt per student. Equal marks share a rank.</p>
          </div>
          <span className="row-actions">
            <Button variant="ghost" icon="RefreshCw" onClick={() => void reload()}>
              Refresh
            </Button>
            <Button variant="secondary" icon="Download" onClick={exportCsv} disabled={!students.length}>
              Export CSV
            </Button>
          </span>
        </div>
        {students.length === 0 ? (
          <EmptyState icon="Users" title="No students yet" text="Students in the exam’s batches show up here." />
        ) : (
          <div className="data-table exam-results-table">
            <div className="table-row table-head">
              <span>Rank</span>
              <span>Student</span>
              <span>Score</span>
              <span>Result</span>
              <span>Time</span>
              <span></span>
            </div>
            {students.map((s) => (
              <div className="table-row" key={s.student.id}>
                <span className="rank-cell">{s.rank ?? "–"}</span>
                <span className="student-cell">
                  <span>
                    <strong>{s.student.name}</strong>
                    <small>
                      {s.student.rollNo ? `Roll ${s.student.rollNo}` : ""}
                      {s.attempts > 1 ? ` · ${s.attempts} attempts` : ""}
                      {s.focusLossCount > 0 ? ` · left screen ${s.focusLossCount}× (${s.totalAwaySeconds}s)` : ""}
                    </small>
                  </span>
                </span>
                <span>{s.score != null ? `${marksText(s.score)} / ${marksText(total)} (${Math.round(s.percent ?? 0)}%)` : "—"}</span>
                <span>
                  {s.inProgress && s.score == null ? (
                    <Badge tone="brand">Writing</Badge>
                  ) : s.score == null ? (
                    <Badge>Not attempted</Badge>
                  ) : s.needsGrading ? (
                    <Badge tone="warning">To grade</Badge>
                  ) : s.passed == null ? (
                    <Badge tone="success">Done</Badge>
                  ) : s.passed ? (
                    <Badge tone="success">Pass</Badge>
                  ) : (
                    <Badge tone="danger">Fail</Badge>
                  )}
                </span>
                <span>
                  {s.timeTakenSeconds != null ? `${Math.max(1, Math.round(s.timeTakenSeconds / 60))} min` : "—"}
                  {s.endReason === "left_screen" ? (
                    <Badge tone="danger">Left screen</Badge>
                  ) : s.endReason === "time_up" ? (
                    <small className="inline-note"> · time up</small>
                  ) : s.endReason === "closed" ? (
                    <small className="inline-note"> · closed</small>
                  ) : null}
                </span>
                <span>
                  {s.bestAttemptId && (
                    <Button variant={s.needsGrading ? "primary" : "secondary"} onClick={() => setReviewing(s.bestAttemptId)}>
                      {s.needsGrading ? "Grade" : "Review"}
                    </Button>
                  )}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
      {data.questions.length > 0 && summary.attempted > 0 && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>Question analysis</h2>
              <p>Share of students who got each question right. Low bars show topics to revise.</p>
            </div>
          </div>
          <div className="q-analysis">
            {data.questions.map((q, i) => (
              <div key={q.id}>
                <span className="q-number">Q{i + 1}</span>
                <MathText className="q-analysis-text" text={q.text} />
                <span className="bar">
                  <i style={{ width: `${q.correctPercent ?? 0}%` }} className={(q.correctPercent ?? 0) < 40 ? "low" : ""} />
                </span>
                <strong>{q.type === "descriptive" ? "Graded" : `${Math.round(q.correctPercent ?? 0)}%`}</strong>
              </div>
            ))}
          </div>
        </section>
      )}
      {reviewing && (
        <AttemptDrawer
          examId={examId}
          attemptId={reviewing}
          onClose={() => setReviewing(null)}
          onDone={() => {
            setReviewing(null)
            void reload()
          }}
        />
      )}
    </>
  )
}

interface AttemptDetail {
  attempt: { id: string; status: string; score: number | null; membership: { displayName: string | null; rollNo: string | null; user: { name: string } } }
  answers: {
    question: TeacherQuestion
    response: Response | null
    isCorrect: boolean | null
    marksAwarded: number | null
    feedback: string | null
    needsGrading: boolean
  }[]
}

function AttemptDrawer({ examId, attemptId, onClose, onDone }: { examId: string; attemptId: string; onClose: () => void; onDone: () => void }) {
  const call = useTenantCall()
  const { toast } = useApp()
  const { busy, error, run } = useAction()
  const { data, error: loadError } = useTenantData<AttemptDetail>(`/admin/exams/${examId}/attempts/${attemptId}`)
  const [grades, setGrades] = useState<Record<string, { marks: string; feedback: string }>>({})
  useEffect(() => {
    if (!data) return
    setGrades(
      Object.fromEntries(
        data.answers.map((a) => [a.question.id, { marks: a.marksAwarded == null ? "" : String(a.marksAwarded), feedback: a.feedback ?? "" }]),
      ),
    )
  }, [data])
  const name = data ? data.attempt.membership.displayName || data.attempt.membership.user.name : ""

  return (
    <Drawer
      title={name || "Answers"}
      subtitle={data ? `Score ${data.attempt.score ?? "–"}${data.attempt.status === "submitted" ? " · grading pending" : ""}` : undefined}
      onClose={onClose}
      busy={busy}
      error={error ?? loadError}
      submitLabel="Save marks"
      onSubmit={() =>
        run(async () => {
          if (!data) return
          const changed = data.answers
            .filter((a) => {
              const g = grades[a.question.id]
              if (!g || g.marks.trim() === "") return false
              return Number(g.marks) !== a.marksAwarded || (g.feedback.trim() || null) !== a.feedback
            })
            .map((a) => ({ questionId: a.question.id, marks: Number(grades[a.question.id].marks), feedback: grades[a.question.id].feedback.trim() || null }))
          if (!changed.length) return onClose()
          await call("PUT", `/admin/exams/${examId}/attempts/${attemptId}/grades`, { grades: changed })
          toast("Marks saved")
          onDone()
        })
      }
    >
      {!data && !loadError && <p className="loading-line">Loading…</p>}
      {data?.answers.map((a, i) => (
        <div key={a.question.id} className={`answer-review ${a.needsGrading ? "pending" : a.isCorrect ? "right" : a.isCorrect === false ? "wrong" : ""}`}>
          <header>
            <span className="q-number">Q{i + 1}</span>
            <Badge tone={a.needsGrading ? "warning" : a.isCorrect ? "success" : a.isCorrect === false ? "danger" : "neutral"}>
              {a.needsGrading ? "To grade" : a.isCorrect ? "Correct" : a.isCorrect === false ? (isBlank(a.response) ? "Skipped" : "Wrong") : "—"}
            </Badge>
            <small>out of {marksText(a.question.marks)}</small>
          </header>
          <MathText as="p" className="q-text" text={a.question.text} />
          {a.question.imageUrl && <img className="q-image" src={a.question.imageUrl} alt="" loading="lazy" />}
          <p className="answer-given">
            <small>Answer</small>
            <ResponseView r={a.response} options={a.question.options} />
          </p>
          <div className="two-col">
            <label>
              Marks
              <input
                type="number"
                step={0.25}
                min={-a.question.negativeMarks}
                max={a.question.marks}
                value={grades[a.question.id]?.marks ?? ""}
                onChange={(e) => setGrades((g) => ({ ...g, [a.question.id]: { ...g[a.question.id], marks: e.target.value } }))}
              />
            </label>
            <label>
              Feedback
              <input
                maxLength={1000}
                value={grades[a.question.id]?.feedback ?? ""}
                onChange={(e) => setGrades((g) => ({ ...g, [a.question.id]: { ...g[a.question.id], feedback: e.target.value } }))}
              />
            </label>
          </div>
        </div>
      ))}
    </Drawer>
  )
}

// ═════════════════════════════════════════════════════════════════════════
// Student: list
// ═════════════════════════════════════════════════════════════════════════
export function ExamsPage() {
  const { session } = useApp()
  const { data, error, loading } = useTenantData<{ items: StudentExam[] }>("/me/exams")
  const items = data?.items ?? []
  const live = items.filter((e) => e.phase === "live")
  const upcoming = items.filter((e) => e.phase === "scheduled").sort((a, b) => a.startsAt.localeCompare(b.startsAt))
  const past = items.filter((e) => e.phase === "ended")
  const isStudent = session?.role === "student"

  if (error) return <LoadError error={error} />
  const card = (e: StudentExam) => (
    <article key={e.id} className={`exam-card exam-${e.phase}`}>
      <div>
        <PhaseBadge phase={e.phase} />
        <h3>{e.title}</h3>
        <p>
          {plural(e.questionCount, "question")} · {marksText(e.totalMarks)} marks · {e.durationMinutes} min
        </p>
        <small>
          {e.phase === "scheduled" ? `Opens ${fmtDateTime(e.startsAt)}` : e.phase === "live" ? `Closes ${fmtDateTime(e.endsAt)}` : `Ended ${fmtDate(e.endsAt)}`}
          {e.maxAttempts > 1 ? ` · ${e.attemptsUsed ?? 0}/${e.maxAttempts} attempts used` : ""}
        </small>
      </div>
      <div className="exam-card-side">
        {e.bestScore != null && (
          <span className="score-bubble">
            {marksText(e.bestScore)}/{marksText(e.totalMarks)}
          </span>
        )}
        {isStudent && e.inProgressAttemptId ? (
          <Link to={`/app/exams/${e.id}/take`} className="btn btn-primary">
            Resume <Icon name="Play" size={16} />
          </Link>
        ) : isStudent && e.canStart ? (
          <Link to={`/app/exams/${e.id}/take`} className="btn btn-primary">
            Start <Icon name="Play" size={16} />
          </Link>
        ) : null}
        {(e.attemptsUsed ?? 0) > 0 && e.resultsVisible && !e.inProgressAttemptId && (
          <Link to={`/app/exams/${e.id}/result`} className="btn btn-secondary">
            {e.pendingGrading ? "Result (grading)" : "View result"}
          </Link>
        )}
        {(e.attemptsUsed ?? 0) > 0 && !e.resultsVisible && <small className="inline-note">Submitted. Results soon.</small>}
        {!isStudent && e.phase === "live" && !(e.attemptsUsed ?? 0) && <small className="inline-note">Not taken yet</small>}
      </div>
    </article>
  )

  return (
    <>
      <PageHeader eyebrow="Assessment" title="Online exams" description="Timed exams from your teacher. Your answers save as you go." />
      <Loadable loading={loading} error={null} empty={!loading && items.length === 0} emptyIcon="FileQuestion" emptyTitle="No exams yet" emptyText="When your teacher publishes an exam for your batch, it appears here.">
        {live.length > 0 && (
          <section className="exam-section">
            <h2>Live now</h2>
            {live.map(card)}
          </section>
        )}
        {upcoming.length > 0 && (
          <section className="exam-section">
            <h2>Upcoming</h2>
            {upcoming.map(card)}
          </section>
        )}
        {past.length > 0 && (
          <section className="exam-section">
            <h2>Past exams</h2>
            {past.map(card)}
          </section>
        )}
      </Loadable>
    </>
  )
}

// ═════════════════════════════════════════════════════════════════════════
// Student: taking an exam (full screen, outside the portal layout)
// ═════════════════════════════════════════════════════════════════════════
type SaveState = "saved" | "saving" | "offline" | "error"

export function ExamTakePage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const call = useTenantCall()
  const intro = useTenantData<{ exam: StudentExam; attempts: { id: string; status: string }[]; canStart: boolean }>(`/me/exams/${id}`)
  const [view, setView] = useState<AttemptView | null>(null)
  const [startError, setStartError] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const [done, setDone] = useState<Finished | null>(null)

  const start = useCallback(async (fromClick = false) => {
    setStarting(true)
    setStartError(null)
    // Browsers only allow full screen from a click, so ask right here.
    if (fromClick && intro.data?.exam.requireFullscreen) await enterFullscreen()
    try {
      setView(await call<AttemptView>("POST", `/me/exams/${id}/start`))
    } catch (e) {
      setStartError(errorMessage(e))
    } finally {
      setStarting(false)
    }
  }, [call, id, intro.data?.exam.requireFullscreen])

  // Coming back to a running attempt (reload, another device): resume straight away.
  const running = intro.data?.attempts.some((a) => a.status === "in_progress")
  useEffect(() => {
    if (running && !view && !starting) void start()
  }, [running]) // eslint-disable-line react-hooks/exhaustive-deps

  if (done) {
    exitFullscreen()
    return (
      <div className="exam-shell exam-center">
        <div className="guard-card">
          <span className="stat-icon stat-success">
            <Icon name="CircleCheck" />
          </span>
          <h1>{done.reason === "left_screen" ? "Exam ended" : done.auto ? "Time’s up: submitted" : "Exam submitted"}</h1>
          <p>
            {done.reason === "left_screen" ? "You left the exam screen for too long, so your answers were submitted. " : ""}
            {done.resultsVisible ? "Your result is ready." : "Your teacher will share results soon."}
          </p>
          <div className="class-actions">
            {done.resultsVisible && (
              <Button icon="ChartNoAxesColumn" onClick={() => navigate(`/app/exams/${id}/result`)}>
                See result
              </Button>
            )}
            <Button variant="secondary" onClick={() => navigate("/app/exams")}>
              Back to exams
            </Button>
          </div>
        </div>
      </div>
    )
  }
  if (view) return <ExamRunner view={view} onFinished={setDone} />
  if (startError && /left the exam screen/i.test(startError)) {
    return (
      <div className="exam-shell exam-center">
        <EmptyState icon="TriangleAlert" title="Exam ended" text={startError} />
      </div>
    )
  }

  if (intro.loading) return <div className="exam-shell exam-center"><p className="loading-line">Loading…</p></div>
  if (intro.error || !intro.data) {
    return (
      <div className="exam-shell exam-center">
        <EmptyState icon="TriangleAlert" title="Can’t open this exam" text={intro.error ?? ""} />
      </div>
    )
  }
  const e = intro.data.exam
  return (
    <div className="exam-shell exam-center">
      <div className="guard-card exam-intro">
        <span className="stat-icon stat-brand">
          <Icon name="FileQuestion" />
        </span>
        <h1>{e.title}</h1>
        <ul className="exam-intro-facts">
          <li>
            <Icon name="Timer" size={15} /> {e.durationMinutes} minutes, starting when you press Start
          </li>
          <li>
            <Icon name="ListChecks" size={15} /> {plural(e.questionCount, "question")} · {marksText(e.totalMarks)} marks
          </li>
          <li>
            <Icon name="CalendarClock" size={15} /> Closes {fmtDateTime(e.endsAt)}
          </li>
          <li>
            <Icon name="Save" size={15} /> Answers save automatically. If your connection drops, keep going.
          </li>
          {e.maxAwaySeconds != null && (
            <li className="exam-warning">
              <Icon name="TriangleAlert" size={15} /> Stay on this screen. If you switch apps or tabs, lock the phone or take a call for more than {e.maxAwaySeconds}{" "}
              seconds, your exam ends.
            </li>
          )}
          {e.requireFullscreen && fullscreenSupported() && (
            <li>
              <Icon name="Maximize" size={15} /> The exam opens full screen. Pressing Esc or leaving full screen counts as leaving the exam.
            </li>
          )}
          {e.blockCopy && (
            <li>
              <Icon name="Ban" size={15} /> Copy, paste and right-click are turned off.
            </li>
          )}
        </ul>
        {e.instructions && <p className="exam-instructions">{e.instructions}</p>}
        {startError && <p className="field-error">{startError}</p>}
        <div className="class-actions">
          {intro.data.canStart || running ? (
            <Button icon="Play" disabled={starting} onClick={() => void start(true)}>
              {starting ? "Starting…" : running ? "Resume" : "Start exam"}
            </Button>
          ) : (
            <p className="inline-note">{e.phase === "scheduled" ? `Opens ${fmtDateTime(e.startsAt)}` : "This exam is not open for you now."}</p>
          )}
          <Button variant="secondary" onClick={() => navigate("/app/exams")}>
            Back
          </Button>
        </div>
      </div>
    </div>
  )
}

type Finished = { resultsVisible: boolean; auto: boolean; reason?: string | null }

/**
 * What the exam screen keeps on this device until the attempt ends, so a reload, a crash
 * or a lost connection loses nothing: answers not yet saved, "marked for review", visited.
 */
type LocalAttempt = { pending: Record<string, Response | null>; flagged: string[]; visited: string[] }
const localKey = (attemptId: string) => `classora-exam-${attemptId}`
function readLocal(attemptId: string): LocalAttempt {
  try {
    const v = JSON.parse(localStorage.getItem(localKey(attemptId)) || "null") as LocalAttempt | null
    return { pending: v?.pending ?? {}, flagged: v?.flagged ?? [], visited: v?.visited ?? [] }
  } catch {
    return { pending: {}, flagged: [], visited: [] }
  }
}
function writeLocal(attemptId: string, v: LocalAttempt | null) {
  try {
    if (v) localStorage.setItem(localKey(attemptId), JSON.stringify(v))
    else localStorage.removeItem(localKey(attemptId))
  } catch {
    /* private mode / full storage: the server copy still works */
  }
}

function ExamRunner({ view, onFinished: finish }: { view: AttemptView; onFinished: (d: Finished) => void }) {
  const local = useMemo(() => readLocal(view.attempt.id), [view.attempt.id])
  // The attempt is over: forget this device's copy.
  const onFinished = useCallback(
    (d: Finished) => {
      writeLocal(view.attempt.id, null)
      finish(d)
    },
    [finish, view.attempt.id],
  )
  const call = useTenantCall()
  const slug = useTenantSlug()!
  const [awayNotice, setAwayNotice] = useState<string | null>(null)
  const base = `/me/exams/${view.exam.id}/attempts/${view.attempt.id}`
  // Answers given here but not saved yet (e.g. offline, then the page reloaded) win.
  const [responses, setResponses] = useState<Record<string, Response | null>>(() => ({ ...view.responses, ...local.pending }))
  const [index, setIndex] = useState(0)
  const [flagged, setFlagged] = useState<Set<string>>(() => new Set(local.flagged))
  const [visited, setVisited] = useState<Set<string>>(() => new Set([...local.visited, view.questions[0]?.id].filter(Boolean) as string[]))
  const [timeNotice, setTimeNotice] = useState<string | null>(null)
  const [saveState, setSaveState] = useState<SaveState>("saved")
  const [confirming, setConfirming] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)

  // Server clock offset: the deadline is the server's, not this device's.
  const offset = useMemo(() => new Date(view.serverTime).getTime() - Date.now(), [view.serverTime])
  const deadline = new Date(view.attempt.deadlineAt).getTime()
  const [remaining, setRemaining] = useState(() => (deadline - (Date.now() + offset)) / 1000)

  const dirty = useRef(new Map<string, number>(Object.keys(local.pending).map((qid) => [qid, 1]))) // questionId → version
  const latest = useRef(responses)
  latest.current = responses
  const finished = useRef(false)

  const flush = useCallback(async () => {
    if (!dirty.current.size || finished.current) return true
    const batch = [...dirty.current.entries()]
    setSaveState("saving")
    try {
      await call("PUT", `${base}/answers`, { answers: batch.map(([questionId]) => ({ questionId, response: latest.current[questionId] ?? null })) })
      // Only clear what wasn't changed again while we were saving.
      for (const [qid, v] of batch) if (dirty.current.get(qid) === v) dirty.current.delete(qid)
      setSaveState(dirty.current.size ? "saving" : "saved")
      return true
    } catch (e) {
      if (e instanceof ApiError && e.code === "ATTEMPT_CLOSED") {
        finished.current = true
        const reason = (e.details as { reason?: string } | undefined)?.reason
        onFinished({ resultsVisible: view.exam.resultVisibility === "immediate", auto: true, reason })
        return false
      }
      setSaveState(e instanceof ApiError && e.status === 0 ? "offline" : "error")
      return false
    }
  }, [base, call, onFinished, view.exam.resultVisibility])

  useEffect(() => {
    if (finished.current) return
    const pending: Record<string, Response | null> = {}
    for (const qid of dirty.current.keys()) pending[qid] = responses[qid] ?? null
    writeLocal(view.attempt.id, { pending, flagged: [...flagged], visited: [...visited] })
  }, [responses, flagged, visited, saveState, view.attempt.id])
  useEffect(() => {
    const id = view.questions[index]?.id
    if (id) setVisited((v) => (v.has(id) ? v : new Set(v).add(id)))
  }, [index, view.questions])
  // Back online: save straight away.
  useEffect(() => {
    const online = () => void flush()
    window.addEventListener("online", online)
    return () => window.removeEventListener("online", online)
  }, [flush])

  // Debounced autosave + retry loop.
  useEffect(() => {
    const t = window.setInterval(() => void flush(), 4000)
    return () => window.clearInterval(t)
  }, [flush])
  const timer = useRef<number | undefined>(undefined)
  const answer = (qid: string, r: Response | null) => {
    setResponses((s) => ({ ...s, [qid]: r }))
    dirty.current.set(qid, (dirty.current.get(qid) ?? 0) + 1)
    setSaveState("saving")
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => void flush(), 1200)
  }

  const submit = useCallback(
    async (auto: boolean) => {
      if (finished.current) return
      setSubmitting(true)
      setSubmitError(null)
      await flush()
      try {
        const r = await call<{ resultsVisible: boolean; attempt: { autoSubmitted: boolean } }>("POST", `${base}/submit`)
        finished.current = true
        onFinished({ resultsVisible: r.resultsVisible, auto: auto || r.attempt.autoSubmitted })
      } catch (e) {
        setSubmitError(errorMessage(e))
        setSubmitting(false)
      }
    },
    [base, call, flush, onFinished],
  )

  // Countdown; at zero, submit (the server would auto-submit anyway after a short grace).
  useEffect(() => {
    const t = window.setInterval(() => {
      const left = (deadline - (Date.now() + offset)) / 1000
      setRemaining(left)
      if (left <= 300 && left > 299) setTimeNotice("5 minutes left. Check your answers.")
      if (left <= 60 && left > 59) setTimeNotice("1 minute left. Your answers are submitted automatically when time is up.")
      if (left <= 0 && !finished.current) void submit(true)
    }, 1000)
    return () => window.clearInterval(t)
  }, [deadline, offset, submit])

  // Leaving the exam = tab/app hidden, OR full screen left (when required), OR page closed.
  // The page reports "hidden"/"visible"; the server measures the gap and ends the
  // attempt past the teacher's limit (maxAwaySeconds).
  const needFullscreen = Boolean(view.exam.requireFullscreen) && fullscreenSupported()
  const [awaySince, setAwaySince] = useState<number | null>(null)
  const [, tick] = useState(0)
  useEffect(() => {
    let away = false
    let awayAt = 0
    const event = (body: { type: "hidden" | "visible"; awayMs?: number }) =>
      api<{ terminated: boolean; awaySeconds?: number }>("POST", `/t/${slug}${base}/events`, body, { keepalive: true })
    const ended = () => {
      finished.current = true
      onFinished({ resultsVisible: view.exam.resultVisibility === "immediate", auto: true, reason: "left_screen" })
    }
    const isAway = () => document.visibilityState === "hidden" || (needFullscreen && !document.fullscreenElement)
    const update = () => {
      if (finished.current) return
      const now = isAway()
      if (now === away) return
      away = now
      if (away) {
        awayAt = Date.now()
        setAwaySince(awayAt)
        void event({ type: "hidden" }).catch(() => undefined)
        void flush()
        return
      }
      const awayMs = Date.now() - awayAt
      setAwaySince(null)
      void event({ type: "visible", awayMs })
        .then((r) => {
          if (r.terminated) ended()
          else if (awayMs > 500) {
            const limit = view.exam.maxAwaySeconds
            setAwayNotice(
              `You left the exam for ${Math.max(1, Math.round(awayMs / 1000))} s.` +
                (limit != null ? ` Leaving for more than ${limit} s ends your exam.` : " Your teacher can see this."),
            )
          }
        })
        .catch((e) => {
          if (e instanceof ApiError && e.code === "ATTEMPT_CLOSED") ended()
        })
    }
    // Closing the tab/browser: report it while the page can still send (keepalive).
    const onPageHide = () => {
      if (!finished.current && !away) void event({ type: "hidden" }).catch(() => undefined)
    }
    const onUnload = (e: BeforeUnloadEvent) => {
      if (!finished.current) {
        e.preventDefault()
        e.returnValue = ""
      }
    }
    document.addEventListener("visibilitychange", update)
    document.addEventListener("fullscreenchange", update)
    window.addEventListener("pagehide", onPageHide)
    window.addEventListener("beforeunload", onUnload)
    update() // reopened after a reload: not full screen yet → the clock starts now
    return () => {
      document.removeEventListener("visibilitychange", update)
      document.removeEventListener("fullscreenchange", update)
      window.removeEventListener("pagehide", onPageHide)
      window.removeEventListener("beforeunload", onUnload)
    }
  }, [base, slug, flush, onFinished, needFullscreen, view.exam.maxAwaySeconds, view.exam.resultVisibility])

  // Countdown on the "return to full screen" cover.
  useEffect(() => {
    if (awaySince === null) return
    const t = window.setInterval(() => tick((n) => n + 1), 250)
    return () => window.clearInterval(t)
  }, [awaySince])
  const awayLeft =
    awaySince !== null && view.exam.maxAwaySeconds != null ? Math.max(0, view.exam.maxAwaySeconds - (Date.now() - awaySince) / 1000) : null

  // Copy protection (deterrent only: a browser can't stop screenshots or a second phone).
  useEffect(() => {
    if (!view.exam.blockCopy) return
    const block = (e: Event) => e.preventDefault()
    const keys = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && ["c", "x", "v", "a", "p", "s", "u"].includes(e.key.toLowerCase())) e.preventDefault()
      if (e.key === "PrintScreen") e.preventDefault()
    }
    const events = ["copy", "cut", "paste", "contextmenu", "dragstart", "selectstart"] as const
    events.forEach((t) => document.addEventListener(t, block))
    document.addEventListener("keydown", keys)
    return () => {
      events.forEach((t) => document.removeEventListener(t, block))
      document.removeEventListener("keydown", keys)
    }
  }, [view.exam.blockCopy])

  const qs = view.questions
  const q = qs[index]
  const r = responses[q.id] ?? null
  const answeredCount = qs.filter((x) => !isBlank(responses[x.id])).length
  const low = remaining < 300

  return (
    <div className={`exam-shell ${view.exam.blockCopy ? "no-copy" : ""}`}>
      <header className="exam-top">
        <div>
          <strong>{view.exam.title}</strong>
          <small>
            {answeredCount}/{qs.length} answered ·{" "}
            <span className={`save-${saveState}`}>
              {saveState === "saved" ? "All answers saved" : saveState === "saving" ? "Saving…" : saveState === "offline" ? "Offline: will retry" : "Couldn’t save: retrying"}
            </span>
          </small>
        </div>
        <span className={`exam-timer ${low ? "low" : ""}`} role="timer" aria-live={low ? "polite" : "off"}>
          <Icon name="Timer" size={16} /> {clock(remaining)}
        </span>
        <Button onClick={() => setConfirming(true)} disabled={submitting}>
          Submit
        </Button>
      </header>
      {needFullscreen && awaySince !== null && (
        <div className="fullscreen-cover" role="alertdialog" aria-modal="true" aria-labelledby="fs-title">
          <div className="guard-card">
            <span className="stat-icon stat-warning">
              <Icon name="Maximize" />
            </span>
            <h2 id="fs-title">Return to full screen</h2>
            <p>
              {awayLeft !== null
                ? `Your exam ends in ${Math.ceil(awayLeft)} s unless you go back to full screen.`
                : "The exam continues in full screen. Your teacher can see that you left it."}
            </p>
            <Button icon="Maximize" onClick={() => void enterFullscreen()}>
              Back to full screen
            </Button>
          </div>
        </div>
      )}
      {timeNotice && (
        <div className="exam-away-notice exam-time-notice" role="alert">
          <Icon name="Timer" size={16} /> {timeNotice}
          <button className="icon-button" aria-label="Dismiss" onClick={() => setTimeNotice(null)}>
            <Icon name="X" size={15} />
          </button>
        </div>
      )}
      {awayNotice && (
        <div className="exam-away-notice" role="alert">
          <Icon name="TriangleAlert" size={16} /> {awayNotice}
          <button className="icon-button" aria-label="Dismiss" onClick={() => setAwayNotice(null)}>
            <Icon name="X" size={15} />
          </button>
        </div>
      )}
      <div className="exam-body">
        <main className="exam-question">
          <div className="q-head">
            <span className="q-number">
              Question {index + 1} of {qs.length}
            </span>
            <small>
              {marksText(q.marks)} marks{q.negativeMarks ? ` · −${marksText(q.negativeMarks)} if wrong` : ""} · {TYPE_LABEL[q.type]}
            </small>
          </div>
          <MathText as="p" className="q-text" text={q.text} />
          {q.imageUrl && <img className="q-image" src={q.imageUrl} alt="" />}
          <AnswerInput question={q} value={r} onChange={(v) => answer(q.id, v)} />
          <div className="exam-nav">
            <Button variant="secondary" icon="ArrowLeft" disabled={index === 0} onClick={() => setIndex(index - 1)}>
              Previous
            </Button>
            <Button
              variant="ghost"
              icon="Flag"
              onClick={() =>
                setFlagged((f) => {
                  const n = new Set(f)
                  if (n.has(q.id)) n.delete(q.id)
                  else n.add(q.id)
                  return n
                })
              }
            >
              {flagged.has(q.id) ? "Unmark" : "Mark for review"}
            </Button>
            {!isBlank(r) && (
              <Button variant="ghost" icon="Eraser" onClick={() => answer(q.id, null)}>
                Clear
              </Button>
            )}
            {index < qs.length - 1 ? (
              <Button icon="ArrowRight" onClick={() => setIndex(index + 1)}>
                Next
              </Button>
            ) : (
              <Button icon="Send" onClick={() => setConfirming(true)}>
                Finish
              </Button>
            )}
          </div>
        </main>
        <aside className="exam-palette" aria-label="Questions">
          <small>Questions</small>
          <div>
            {qs.map((x, i) => {
              const done = !isBlank(responses[x.id])
              const state = done && flagged.has(x.id) ? "answered-flagged" : flagged.has(x.id) ? "flagged" : done ? "answered" : visited.has(x.id) ? "skipped" : "unseen"
              const words = { "answered-flagged": "answered and marked for review", flagged: "marked for review", answered: "answered", skipped: "not answered", unseen: "not visited" }[state]
              return (
                <button key={x.id} className={[i === index ? "current" : "", state].join(" ")} onClick={() => setIndex(i)} aria-label={`Question ${i + 1}, ${words}`} aria-current={i === index ? "step" : undefined}>
                  {i + 1}
                </button>
              )
            })}
          </div>
          <ul className="palette-legend">
            <li>
              <i className="answered" /> Answered
            </li>
            <li>
              <i className="skipped" /> Not answered
            </li>
            <li>
              <i className="flagged" /> Marked for review
            </li>
            <li>
              <i className="answered-flagged" /> Answered &amp; marked
            </li>
            <li>
              <i className="unseen" /> Not visited
            </li>
          </ul>
        </aside>
      </div>
      {confirming && (
        <div className="drawer-backdrop" onClick={() => !submitting && setConfirming(false)}>
          <div className="guard-card exam-confirm" onClick={(e) => e.stopPropagation()}>
            <h2>Submit your exam?</h2>
            <p>
              You answered {answeredCount} of {qs.length}.{qs.length - answeredCount > 0 ? ` ${plural(qs.length - answeredCount, "question")} still blank.` : ""}
              {flagged.size ? ` ${flagged.size} marked for review.` : ""} You can’t change answers after submitting.
            </p>
            {submitError && <p className="field-error">{submitError}</p>}
            <div className="class-actions">
              <Button icon="Send" disabled={submitting} onClick={() => void submit(false)}>
                {submitting ? "Submitting…" : "Yes, submit"}
              </Button>
              <Button variant="secondary" disabled={submitting} onClick={() => setConfirming(false)}>
                Keep writing
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function AnswerInput({ question, value, onChange }: { question: StudentQuestion; value: Response | null; onChange: (r: Response | null) => void }) {
  const selected = value && "selected" in value ? value.selected : []
  switch (question.type) {
    case "single_choice":
    case "true_false":
    case "multiple_choice": {
      const multi = question.type === "multiple_choice"
      return (
        <div className="answer-options" role={multi ? "group" : "radiogroup"}>
          {multi && <small className="inline-note">Select every correct option.</small>}
          {(question.options ?? []).map((o, i) => {
            const on = selected.includes(o.id)
            return (
              <button
                key={o.id}
                type="button"
                role={multi ? "checkbox" : "radio"}
                aria-checked={on}
                className={on ? "chosen" : ""}
                onClick={() => {
                  const next = multi ? (on ? selected.filter((s) => s !== o.id) : [...selected, o.id]) : on ? [] : [o.id]
                  onChange(next.length ? { selected: next } : null)
                }}
              >
                <span className="option-key">{question.type === "true_false" ? (o.id === "true" ? "T" : "F") : String.fromCharCode(65 + i)}</span>
                <OptionContent o={o} />
              </button>
            )
          })}
        </div>
      )
    }
    case "numeric":
      return (
        <label className="answer-field">
          Your answer
          <input
            type="number"
            inputMode="decimal"
            step="any"
            value={value && "value" in value ? String(value.value) : ""}
            onChange={(e) => onChange(e.target.value === "" ? null : { value: Number(e.target.value) })}
          />
        </label>
      )
    case "short_text":
      return (
        <label className="answer-field">
          Your answer
          <input maxLength={500} value={value && "text" in value ? value.text : ""} onChange={(e) => onChange(e.target.value ? { text: e.target.value } : null)} />
        </label>
      )
    case "descriptive":
      return (
        <label className="answer-field">
          Your answer
          <textarea rows={10} maxLength={20000} value={value && "text" in value ? value.text : ""} onChange={(e) => onChange(e.target.value ? { text: e.target.value } : null)} />
        </label>
      )
  }
}

// ═════════════════════════════════════════════════════════════════════════
// Student: result
// ═════════════════════════════════════════════════════════════════════════
interface ResultData {
  exam: StudentExam
  attempt: { submittedAt: string | null; autoSubmitted: boolean; needsGrading: boolean | null }
  score: number
  totalMarks: number
  percent: number | null
  passed: boolean | null
  rank: number | null
  classStats: { count: number; average: number | null; highest: number | null } | null
  review: {
    question: StudentQuestion
    response: Response | null
    isCorrect: boolean | null
    marksAwarded: number | null
    feedback: string | null
    correctAnswer: { selected?: string[]; value?: number; tolerance?: number; accepted?: string[] } | null
    explanation: string | null
  }[]
}

export function ExamResultPage() {
  const { id } = useParams()
  const { data, error, loading } = useTenantData<ResultData>(`/me/exams/${id}/result`)
  if (loading && !data) return <p className="loading-line">Loading…</p>
  if (error || !data) {
    return (
      <>
        <Link to="/app/exams" className="back-link">
          <Icon name="ArrowLeft" size={15} /> All exams
        </Link>
        <EmptyState icon="Hourglass" title="Result not available" text={error ?? ""} />
      </>
    )
  }
  const correctText = (r: ResultData["review"][number]) => {
    const c = r.correctAnswer
    if (!c) return null
    if (c.selected) return <ResponseView r={{ selected: c.selected }} options={r.question.options} />
    if (c.value != null) return `${c.value}${c.tolerance ? ` (± ${c.tolerance})` : ""}`
    return c.accepted?.join(" / ") ?? null
  }

  return (
    <>
      <Link to="/app/exams" className="back-link">
        <Icon name="ArrowLeft" size={15} /> All exams
      </Link>
      <PageHeader
        eyebrow="Exam result"
        title={data.exam.title}
        description={data.attempt.submittedAt ? `Submitted ${fmtDateTime(data.attempt.submittedAt)}${data.attempt.autoSubmitted ? " (time ran out)" : ""}` : undefined}
      />
      {data.attempt.needsGrading && <p className="exam-lock">Your teacher is still marking the written answers. Your score may go up.</p>}
      <div className="quick-stats admin-stats">
        <StatCard label="Score" value={`${marksText(data.score)}/${marksText(data.totalMarks)}`} detail={data.percent != null ? `${Math.round(data.percent)}%` : ""} icon="Award" tone="brand" />
        <StatCard
          label="Result"
          value={data.passed == null ? "–" : data.passed ? "Pass" : "Try again"}
          detail={data.exam.passPercent != null ? `Pass mark ${data.exam.passPercent}%` : "No pass mark"}
          icon={data.passed ? "BadgeCheck" : "Target"}
          tone={data.passed ? "success" : "warning"}
        />
        <StatCard label="Rank" value={data.rank != null ? `#${data.rank}` : "–"} detail={data.classStats ? `of ${data.classStats.count} students` : "After the exam ends"} icon="Trophy" tone="warning" />
        <StatCard label="Class average" value={data.classStats?.average != null ? marksText(data.classStats.average) : "–"} detail={data.classStats?.highest != null ? `Top score ${marksText(data.classStats.highest)}` : ""} icon="Users" tone="info" />
      </div>
      <section className="panel">
        <div className="panel-header">
          <div>
            <h2>Review</h2>
            <p>Your answers{data.review.some((r) => r.correctAnswer) ? " with the correct ones" : ""}</p>
          </div>
        </div>
        <div className="question-list">
          {data.review.map((r, i) => {
            const correct = correctText(r)
            return (
              <article key={r.question.id} className={`question-card answer-review ${r.isCorrect ? "right" : r.isCorrect === false ? "wrong" : "pending"}`}>
                <header>
                  <span className="q-number">Q{i + 1}</span>
                  <Badge tone={r.isCorrect ? "success" : r.isCorrect === false ? (isBlank(r.response) ? "neutral" : "danger") : "warning"}>
                    {r.isCorrect ? "Correct" : r.isCorrect === false ? (isBlank(r.response) ? "Skipped" : "Wrong") : "Being marked"}
                  </Badge>
                  <span className="q-marks">
                    {r.marksAwarded != null ? marksText(r.marksAwarded) : "–"} / {marksText(r.question.marks)}
                  </span>
                </header>
                <MathText as="p" className="q-text" text={r.question.text} />
                {r.question.imageUrl && <img className="q-image" src={r.question.imageUrl} alt="" loading="lazy" />}
                <p className="answer-given">
                  <small>Your answer</small>
                  <ResponseView r={r.response} options={r.question.options} />
                </p>
                {correct && !r.isCorrect && (
                  <p className="answer-given correct">
                    <small>Correct answer</small>
                    {correct}
                  </p>
                )}
                {r.explanation && <MathText as="p" className="inline-note" text={r.explanation} />}
                {r.feedback && (
                  <p className="inline-note">
                    <Icon name="MessageSquare" size={13} /> Teacher: {r.feedback}
                  </p>
                )}
              </article>
            )
          })}
        </div>
      </section>
    </>
  )
}

// ═════════════════════════════════════════════════════════════════════════
// Bulk upload (CSV) — question bank or one exam
// ═════════════════════════════════════════════════════════════════════════
interface ImportErrorDetails {
  errors?: { line: number; message: string }[]
  total?: number
}

function BulkUploadDrawer({ endpoint, withMeta, onClose, onDone }: { endpoint: string; withMeta?: boolean; onClose: () => void; onDone: () => void }) {
  const call = useTenantCall()
  const slug = useTenantSlug()!
  const { toast } = useApp()
  const [file, setFile] = useState<{ name: string; text: string } | null>(null)
  const [defaults, setDefaults] = useState({ marks: "1", negativeMarks: "0", subject: "", chapter: "" })
  const [checked, setChecked] = useState<{ valid: number } | null>(null)
  const [rowErrors, setRowErrors] = useState<{ line: number; message: string }[]>([])
  const { busy, error, setError, run } = useAction()

  const body = (dryRun: boolean) => ({
    csv: file!.text,
    dryRun,
    defaults: {
      marks: Number(defaults.marks) || 1,
      negativeMarks: Number(defaults.negativeMarks) || 0,
      ...(withMeta && defaults.subject.trim() ? { subject: defaults.subject.trim() } : {}),
      ...(withMeta && defaults.chapter.trim() ? { chapter: defaults.chapter.trim() } : {}),
    },
  })
  const send = (dryRun: boolean) =>
    run(async () => {
      if (!file) throw new Error("Choose a CSV file first")
      setRowErrors([])
      try {
        const r = await call<{ valid?: number; imported?: number }>("POST", endpoint, body(dryRun))
        if (dryRun) setChecked({ valid: r.valid ?? 0 })
        else {
          toast(`${plural(r.imported ?? 0, "question")} uploaded`)
          onDone()
        }
      } catch (e) {
        if (e instanceof ApiError && e.code === "IMPORT_INVALID") {
          setChecked(null)
          setRowErrors((e.details as ImportErrorDetails)?.errors ?? [])
        }
        throw e
      }
    })

  return (
    <Drawer
      title="Upload questions"
      subtitle="One question per row. From Excel: File → Save as → CSV UTF-8."
      onClose={onClose}
      busy={busy}
      error={error}
      submitLabel={checked ? `Upload ${plural(checked.valid, "question")}` : "Check file"}
      onSubmit={() => send(!checked)}
    >
      <Button
        variant="ghost"
        icon="Download"
        onClick={() => void downloadFile(`/t/${slug}/admin/question-bank/template.csv`, "question-upload-template.csv").catch((e) => setError(errorMessage(e)))}
      >
        Download the template
      </Button>
      <small className="inline-note">
        Columns: type (single, multiple, true_false, numeric, short, written), question, option_a…option_e, correct (B or A,C; true/false; a number;
        answers separated by |), marks, negative_marks, tolerance, explanation{withMeta ? ", subject, chapter, difficulty, tags" : ""}.
      </small>
      <label>
        CSV file
        <input
          type="file"
          accept=".csv,text/csv"
          onChange={async (e) => {
            const f = e.target.files?.[0]
            setChecked(null)
            setRowErrors([])
            setError(null)
            if (!f) return setFile(null)
            if (f.size > 2_000_000) return setError("The file is larger than 2 MB. Split it into smaller files.")
            setFile({ name: f.name, text: await f.text() })
          }}
        />
      </label>
      <div className="two-col">
        <label>
          Default marks
          <input type="number" min={0.25} step={0.25} value={defaults.marks} onChange={(e) => setDefaults({ ...defaults, marks: e.target.value })} />
        </label>
        <label>
          Default minus for wrong
          <input type="number" min={0} step={0.25} value={defaults.negativeMarks} onChange={(e) => setDefaults({ ...defaults, negativeMarks: e.target.value })} />
        </label>
      </div>
      {withMeta && (
        <div className="two-col">
          <label>
            Subject (if not in the file)
            <input value={defaults.subject} onChange={(e) => setDefaults({ ...defaults, subject: e.target.value })} />
          </label>
          <label>
            Chapter (if not in the file)
            <input value={defaults.chapter} onChange={(e) => setDefaults({ ...defaults, chapter: e.target.value })} />
          </label>
        </div>
      )}
      {checked && (
        <p className="field-ok">
          <Icon name="CircleCheck" size={15} /> {plural(checked.valid, "question")} ready. Nothing is saved until you press Upload.
        </p>
      )}
      {rowErrors.length > 0 && (
        <div className="import-errors">
          <strong>Fix these rows and choose the file again:</strong>
          <ul>
            {rowErrors.map((r) => (
              <li key={r.line}>
                Line {r.line}: {r.message}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Drawer>
  )
}

// ═════════════════════════════════════════════════════════════════════════
// Pick questions from the question bank into an exam
// ═════════════════════════════════════════════════════════════════════════
interface Facets {
  items: { subject: string | null; count: number; chapters: { chapter: string | null; count: number }[] }[]
  total: number
}
type BankFilter = { subject: string; chapter: string; difficulty: string; type: string; search: string }

function BankFilters({ value, onChange }: { value: BankFilter; onChange: (v: BankFilter) => void }) {
  const { data } = useTenantData<Facets>("/admin/question-bank/facets")
  const chapters = data?.items.find((s) => (s.subject ?? "") === value.subject)?.chapters ?? []
  return (
    <div className="bank-filters">
      <input className="control" placeholder="Search questions" value={value.search} onChange={(e) => onChange({ ...value, search: e.target.value })} />
      <select className="control" value={value.subject} onChange={(e) => onChange({ ...value, subject: e.target.value, chapter: "" })}>
        <option value="">All subjects</option>
        {data?.items
          .filter((s) => s.subject)
          .map((s) => (
            <option key={s.subject} value={s.subject!}>
              {s.subject} ({s.count})
            </option>
          ))}
      </select>
      <select className="control" value={value.chapter} disabled={!value.subject} onChange={(e) => onChange({ ...value, chapter: e.target.value })}>
        <option value="">All chapters</option>
        {chapters
          .filter((c) => c.chapter)
          .map((c) => (
            <option key={c.chapter} value={c.chapter!}>
              {c.chapter} ({c.count})
            </option>
          ))}
      </select>
      <select className="control" value={value.difficulty} onChange={(e) => onChange({ ...value, difficulty: e.target.value })}>
        <option value="">Any difficulty</option>
        <option value="easy">Easy</option>
        <option value="medium">Medium</option>
        <option value="hard">Hard</option>
      </select>
      <select className="control" value={value.type} onChange={(e) => onChange({ ...value, type: e.target.value })}>
        <option value="">Any type</option>
        {(Object.keys(TYPE_LABEL) as QType[]).map((t) => (
          <option key={t} value={t}>
            {TYPE_LABEL[t]}
          </option>
        ))}
      </select>
    </div>
  )
}

const bankQuery = (f: BankFilter, extra: Record<string, string> = {}) =>
  new URLSearchParams(Object.entries({ ...f, ...extra }).filter(([, v]) => v !== "")).toString()

const DIFF_TONE = { easy: "success", medium: "warning", hard: "danger" } as const

function BankPickerDrawer({ examId, onClose, onDone }: { examId: string; onClose: () => void; onDone: () => void }) {
  const call = useTenantCall()
  const { toast } = useApp()
  const { busy, error, run } = useAction()
  const [f, setF] = useState<BankFilter>({ subject: "", chapter: "", difficulty: "", type: "", search: "" })
  const [selected, setSelected] = useState<Map<string, number>>(new Map()) // id → marks
  const { data, loading } = useTenantData<Paged<TeacherQuestion>>(`/admin/question-bank?${bankQuery(f, { notInExam: examId, limit: "100" })}`)
  const items = data?.items ?? []
  const toggle = (q: TeacherQuestion) =>
    setSelected((s) => {
      const n = new Map(s)
      if (n.has(q.id)) n.delete(q.id)
      else n.set(q.id, q.marks)
      return n
    })
  const totalMarks = [...selected.values()].reduce((a, b) => a + b, 0)
  return (
    <Drawer
      title="Add from question bank"
      subtitle={selected.size ? `${plural(selected.size, "question")} selected · ${marksText(totalMarks)} marks` : "Questions already in this exam are hidden."}
      onClose={onClose}
      busy={busy}
      error={error}
      submitLabel={selected.size ? `Add ${plural(selected.size, "question")}` : "Add questions"}
      onSubmit={() =>
        run(async () => {
          if (!selected.size) throw new Error("Tick at least one question")
          const r = await call<{ added: number; skipped: number }>("POST", `/admin/exams/${examId}/questions/from-bank`, { bankItemIds: [...selected.keys()] })
          toast(`${plural(r.added, "question")} added${r.skipped ? `, ${r.skipped} already in the exam` : ""}`)
          onDone()
        })
      }
    >
      <BankFilters value={f} onChange={setF} />
      {items.length > 0 && (
        <div className="row-actions">
          <Button variant="ghost" icon="CheckCheck" onClick={() => setSelected(new Map([...selected, ...items.map((q) => [q.id, q.marks] as [string, number])]))}>
            Select all shown ({items.length})
          </Button>
          {selected.size > 0 && (
            <Button variant="ghost" icon="X" onClick={() => setSelected(new Map())}>
              Clear
            </Button>
          )}
        </div>
      )}
      {loading && !data && <p className="loading-line">Loading…</p>}
      {!loading && items.length === 0 && <p className="inline-note">No questions match. Question setters add them under Question bank.</p>}
      <div className="bank-pick-list">
        {items.map((q) => (
          <label key={q.id} className={`bank-pick ${selected.has(q.id) ? "on" : ""}`}>
            <input type="checkbox" checked={selected.has(q.id)} onChange={() => toggle(q)} />
            <span>
              <span className="bank-meta">
                <Badge tone="brand">{TYPE_LABEL[q.type]}</Badge>
                {q.difficulty && <Badge tone={DIFF_TONE[q.difficulty]}>{q.difficulty}</Badge>}
                <small>
                  {[q.subject, q.chapter].filter(Boolean).join(" · ")} · {marksText(q.marks)} marks
                  {q.usedInExams ? ` · used in ${plural(q.usedInExams, "exam")}` : ""}
                </small>
              </span>
              <MathText className="q-text" text={q.text} />
            </span>
          </label>
        ))}
      </div>
      {data && data.total > items.length && <small className="inline-note">Showing {items.length} of {data.total}. Narrow the filters to see more.</small>}
    </Drawer>
  )
}

// ═════════════════════════════════════════════════════════════════════════
// Question bank page
// ═════════════════════════════════════════════════════════════════════════
export function AdminQuestionBank() {
  const call = useTenantCall()
  const { toast } = useApp()
  const { can } = useAdminAccess()
  const canWrite = can("questions.manage")
  const [f, setF] = useState<BankFilter>({ subject: "", chapter: "", difficulty: "", type: "", search: "" })
  const [page, setPage] = useState(1)
  const { data, error, loading, reload } = useTenantData<Paged<TeacherQuestion>>(`/admin/question-bank?${bankQuery(f, { page: String(page), limit: "30" })}`)
  const [editing, setEditing] = useState<TeacherQuestion | "new" | null>(null)
  const [uploading, setUploading] = useState(false)
  const action = useAction()
  useEffect(() => setPage(1), [f])

  return (
    <>
      <PageHeader
        eyebrow="Assessment"
        title="Question bank"
        description={
          canWrite
            ? "Write or upload questions once, by subject and chapter. Teachers pick them into exams."
            : "Questions written by your team. Pick them into an exam from the exam’s page."
        }
        action={
          canWrite ? (
            <>
              <Button icon="Plus" onClick={() => setEditing("new")}>
                Add question
              </Button>
              <Button variant="secondary" icon="Upload" onClick={() => setUploading(true)}>
                Bulk upload
              </Button>
            </>
          ) : undefined
        }
      />
      <BankFilters value={f} onChange={setF} />
      {action.error && <p className="field-error">{action.error}</p>}
      <Loadable
        loading={loading}
        error={error}
        empty={!loading && (data?.items.length ?? 0) === 0}
        emptyIcon="Library"
        emptyTitle="No questions here"
        emptyText={canWrite ? "Add questions one by one, or upload a CSV file." : "Your question setters haven’t added any yet."}
      >
        <p className="inline-note">{plural(data?.total ?? 0, "question")}</p>
        <div className="question-list">
          {data?.items.map((q) => (
            <article key={q.id} className="question-card">
              <header>
                <Badge tone="brand">{TYPE_LABEL[q.type]}</Badge>
                {q.difficulty && <Badge tone={DIFF_TONE[q.difficulty]}>{q.difficulty}</Badge>}
                <small className="inline-note">{[q.subject, q.chapter].filter(Boolean).join(" · ") || "No subject"}</small>
                <span className="q-marks">
                  {marksText(q.marks)} marks{q.negativeMarks ? ` · −${marksText(q.negativeMarks)}` : ""}
                  {q.usedInExams ? ` · in ${plural(q.usedInExams, "exam")}` : ""}
                </span>
                {canWrite && (
                  <span className="row-actions">
                    <button className="icon-button" aria-label="Edit" onClick={() => setEditing(q)}>
                      <Icon name="Pencil" size={15} />
                    </button>
                    <button
                      className="icon-button"
                      aria-label="Archive"
                      onClick={() =>
                        action.run(async () => {
                          if (!window.confirm("Archive this question? Exams that already use it keep their own copy.")) return
                          await call("DELETE", `/admin/question-bank/${q.id}`)
                          toast("Question archived")
                          await reload()
                        })
                      }
                    >
                      <Icon name="Archive" size={15} />
                    </button>
                  </span>
                )}
              </header>
              <MathText as="p" className="q-text" text={q.text} />
              {q.imageUrl && <img className="q-image" src={q.imageUrl} alt="" loading="lazy" />}
              {q.options && (
                <ul className="q-options">
                  {q.options.map((o) => (
                    <li key={o.id} className={o.correct ? "correct" : ""}>
                      <Icon name={o.correct ? "CircleCheck" : "Circle"} size={15} /> <OptionContent o={o} />
                    </li>
                  ))}
                </ul>
              )}
              {q.type === "true_false" && <p className="q-answer">Answer: {q.correct ? "True" : "False"}</p>}
              {q.type === "numeric" && (
                <p className="q-answer">
                  Answer: {q.answer}
                  {q.tolerance ? ` (± ${q.tolerance})` : ""}
                </p>
              )}
              {q.type === "short_text" && <p className="q-answer">Accepted: {q.acceptedAnswers?.join(" · ")}</p>}
            </article>
          ))}
        </div>
        {data && data.totalPages > 1 && (
          <div className="pager">
            <Button variant="secondary" icon="ArrowLeft" disabled={page <= 1} onClick={() => setPage(page - 1)}>
              Previous
            </Button>
            <span className="inline-note">
              Page {page} of {data.totalPages}
            </span>
            <Button variant="secondary" icon="ArrowRight" disabled={page >= data.totalPages} onClick={() => setPage(page + 1)}>
              Next
            </Button>
          </div>
        )}
      </Loadable>
      {editing && (
        <QuestionDrawer
          target={{ kind: "bank" }}
          question={editing === "new" ? undefined : editing}
          onClose={() => setEditing(null)}
          onDone={(again) => {
            if (!again) setEditing(null)
            void reload()
          }}
        />
      )}
      {uploading && (
        <BulkUploadDrawer
          endpoint="/admin/question-bank/import"
          withMeta
          onClose={() => setUploading(false)}
          onDone={() => {
            setUploading(false)
            void reload()
          }}
        />
      )}
    </>
  )
}
