/**
 * Exam content: question/option text with maths, images, and the editor fields that
 * write them (equation buttons + live preview, image upload).
 */
import { Fragment, useId, useRef, useState, type ReactNode } from "react"
import { Icon } from "./ui"
import { ACCEPT_IMAGES, uploadFile } from "./files"
import { errorMessage } from "./api"
import { useTenantSlug } from "./tenant-router"
import { MATH_SNIPPETS, MathText, hasMath } from "./math"

export interface ContentOption {
  id: string
  text: string
  imageUrl?: string | null
}

/** An option as students and teachers see it: text (with maths) and/or an image. */
export function OptionContent({ o }: { o: ContentOption }) {
  return (
    <span className="option-content">
      {o.text && <MathText text={o.text} />}
      {o.imageUrl && <img className="option-image" src={o.imageUrl} alt={o.text ? "" : "Option image"} loading="lazy" />}
    </span>
  )
}

type ResponseLike = { selected: string[] } | { value: number } | { text: string } | null

/** A response (or a correct answer) as readable content. */
export function ResponseView({ r, options, empty = "Not answered" }: { r: ResponseLike; options?: ContentOption[] | null; empty?: string }) {
  if (!r || ("selected" in r && !r.selected.length) || ("text" in r && !r.text.trim())) return <>{empty}</>
  if ("selected" in r) {
    return (
      <span className="response-options">
        {r.selected.map((id, i) => {
          const o = options?.find((x) => x.id === id)
          return <Fragment key={id}>{i > 0 && <span className="sep">, </span>}{o ? <OptionContent o={o} /> : id}</Fragment>
        })}
      </span>
    )
  }
  if ("value" in r) return <>{String(r.value)}</>
  return <span className="pre-line">{r.text}</span>
}

const GROUPS: { key: (typeof MATH_SNIPPETS)[number]["group"]; label: string }[] = [
  { key: "maths", label: "Maths" },
  { key: "symbols", label: "Symbols" },
  { key: "greek", label: "Greek" },
  { key: "chem", label: "Chemistry" },
]

/** Equation buttons for one field. Inserts at the cursor. */
function MathPalette({ onInsert }: { onInsert: (snippet: string) => void }) {
  const [group, setGroup] = useState<(typeof GROUPS)[number]["key"]>("maths")
  return (
    <div className="math-palette" role="group" aria-label="Insert an equation">
      <div className="math-tabs" role="tablist">
        {GROUPS.map((g) => (
          <button key={g.key} type="button" role="tab" aria-selected={group === g.key} className={group === g.key ? "active" : ""} onClick={() => setGroup(g.key)}>
            {g.label}
          </button>
        ))}
      </div>
      <div className="math-buttons">
        {MATH_SNIPPETS.filter((s) => s.group === group).map((s) => (
          <button key={s.title} type="button" title={`${s.title}: ${s.insert}`} aria-label={`Insert ${s.title}`} onMouseDown={(e) => e.preventDefault()} onClick={() => onInsert(s.insert)}>
            {s.label}
          </button>
        ))}
      </div>
      <small className="inline-note">
        Formulas go between dollar signs, e.g. <code>$x^2 + y^2$</code>. Chemistry: <code>$\ce{"{H2SO4}"}$</code>. Change the letters after inserting.
      </small>
    </div>
  )
}

/** Text field with equation buttons and a live preview of the maths. */
export function MathField({
  label,
  value,
  onChange,
  multiline = true,
  rows = 3,
  maxLength = 5000,
  required,
  placeholder,
  ariaLabel,
  compact,
}: {
  label?: ReactNode
  value: string
  onChange: (v: string) => void
  multiline?: boolean
  rows?: number
  maxLength?: number
  required?: boolean
  placeholder?: string
  ariaLabel?: string
  /** Inline (option rows): the equation button sits beside the field. */
  compact?: boolean
}) {
  const id = useId()
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null)
  const [open, setOpen] = useState(false)
  const insert = (snippet: string) => {
    const el = ref.current
    const start = el?.selectionStart ?? value.length
    const end = el?.selectionEnd ?? value.length
    const next = (value.slice(0, start) + snippet + value.slice(end)).slice(0, maxLength)
    onChange(next)
    requestAnimationFrame(() => {
      el?.focus()
      const at = Math.min(start + snippet.length, next.length)
      el?.setSelectionRange(at, at)
    })
  }
  const field = multiline ? (
    <textarea id={id} ref={ref} rows={rows} maxLength={maxLength} required={required} placeholder={placeholder} aria-label={ariaLabel} value={value} onChange={(e) => onChange(e.target.value)} />
  ) : (
    <input id={id} ref={ref} maxLength={maxLength} required={required} placeholder={placeholder} aria-label={ariaLabel} value={value} onChange={(e) => onChange(e.target.value)} />
  )
  const toggle = (
    <button type="button" className={`math-toggle${open ? " active" : ""}`} aria-expanded={open} aria-controls={`${id}-math`} title="Insert an equation" onClick={() => setOpen(!open)}>
      <Icon name="Sigma" size={15} />
      {!compact && <span>Equation</span>}
    </button>
  )
  return (
    <div className={`math-field${compact ? " compact" : ""}`}>
      {label && (
        <div className="math-field-head">
          <label htmlFor={id}>{label}</label>
          {!compact && toggle}
        </div>
      )}
      {compact ? (
        <div className="math-field-row">
          {field}
          {toggle}
        </div>
      ) : (
        <>
          {!label && toggle}
          {field}
        </>
      )}
      {open && (
        <div id={`${id}-math`}>
          <MathPalette onInsert={insert} />
        </div>
      )}
      {hasMath(value) && (
        <div className="math-preview" aria-label="Preview">
          <small>Preview</small>
          <MathText text={value} />
        </div>
      )}
    </div>
  )
}

/** Upload an image (stored on Classora) or remove it. */
export function ImageUpload({ value, onChange, label = "Image", compact }: { value: string; onChange: (v: string) => void; label?: string; compact?: boolean }) {
  const slug = useTenantSlug()!
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const pick = async (file: File | undefined) => {
    if (!file) return
    if (file.size > 5 * 1024 * 1024) return setErr("Images must be 5 MB or smaller.")
    setBusy(true)
    setErr(null)
    try {
      const r = await uploadFile(slug, file, "question")
      if (r.publicUrl) onChange(r.publicUrl)
    } catch (e) {
      setErr(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className={`image-upload${compact ? " compact" : ""}`}>
      {!compact && <span className="field-label">{label}</span>}
      <div className="image-upload-row">
        {value && <img src={value} alt="" />}
        <label className={`btn btn-secondary${compact ? " icon-only" : ""}`} title={value ? "Replace image" : "Add image"}>
          <Icon name={busy ? "Loader" : "ImagePlus"} size={15} />
          {!compact && (busy ? "Uploading…" : value ? "Replace" : "Upload image")}
          <input type="file" accept={ACCEPT_IMAGES} hidden disabled={busy} aria-label={value ? "Replace image" : "Add image"} onChange={(e) => {
            const f = e.target.files?.[0]
            e.target.value = ""
            void pick(f)
          }} />
        </label>
        {value && (
          <button type="button" className={compact ? "icon-button" : "btn btn-ghost"} aria-label="Remove image" title="Remove image" onClick={() => onChange("")}>
            <Icon name="X" size={15} />
            {!compact && "Remove"}
          </button>
        )}
      </div>
      {err && <small className="field-error">{err}</small>}
    </div>
  )
}
