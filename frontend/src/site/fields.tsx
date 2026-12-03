/**
 * Form building blocks for the website editor: fields described by a small spec,
 * drag-to-reorder lists (mouse, touch and keyboard), a link picker and image upload.
 */
import { useEffect, useId, useState, type ReactNode } from "react"
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core"
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import { Icon } from "../app/ui"
import { ACCEPT_IMAGES, uploadFile } from "../app/files"
import { errorMessage } from "../app/api"
import { newId } from "./defaults"
import { ICONS, TONES, type Btn, type IconName, type SiteDoc, type SiteLink } from "./types"
import { SECTION_LABELS } from "./render"

// ── Drag-to-reorder list ─────────────────────────────────────────────────────
export type DragHandle = { attributes: Record<string, unknown>; listeners: Record<string, unknown> | undefined }

function SortableRow({ id, children }: { id: string; children: (h: DragHandle, dragging: boolean) => ReactNode }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id })
  return (
    <div
      ref={setNodeRef}
      className={`sortable-row${isDragging ? " dragging" : ""}`}
      style={{ transform: CSS.Transform.toString(transform), transition }}
    >
      {children({ attributes: attributes as unknown as Record<string, unknown>, listeners: listeners as Record<string, unknown> | undefined }, isDragging)}
    </div>
  )
}

/** Reorder by dragging the handle (or focus it and use Space + arrow keys). */
export function SortableList<T extends { id: string }>({
  items,
  onMove,
  render,
}: {
  items: T[]
  onMove: (from: number, to: number) => void
  render: (item: T, index: number, handle: DragHandle, dragging: boolean) => ReactNode
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
  const end = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return
    const from = items.findIndex((x) => x.id === e.active.id)
    const to = items.findIndex((x) => x.id === e.over!.id)
    if (from >= 0 && to >= 0) onMove(from, to)
  }
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={end}>
      <SortableContext items={items.map((x) => x.id)} strategy={verticalListSortingStrategy}>
        <div className="sortable-list">
          {items.map((it, i) => (
            <SortableRow key={it.id} id={it.id}>
              {(h, dragging) => render(it, i, h, dragging)}
            </SortableRow>
          ))}
        </div>
      </SortableContext>
    </DndContext>
  )
}

export function Handle({ h, label }: { h: DragHandle; label: string }) {
  return (
    <button type="button" className="drag-handle" aria-label={`Drag to reorder: ${label}`} title="Drag to reorder" {...h.attributes} {...h.listeners}>
      <Icon name="GripVertical" size={16} />
    </button>
  )
}

export const move = <T,>(list: T[], from: number, to: number) => arrayMove(list, from, to)

// ── Basic inputs ─────────────────────────────────────────────────────────────
export function TextInput({ label, value, onChange, max = 200, placeholder, hint, multiline, rows = 3 }: {
  label: string; value?: string; onChange: (v: string) => void; max?: number; placeholder?: string; hint?: ReactNode; multiline?: boolean; rows?: number
}) {
  const v = value ?? ""
  const id = useId()
  const hintId = hint ? `${id}-hint` : undefined
  return (
    <div className="bf-field">
      <label className="bf-label" htmlFor={id}>
        {label}
        {v.length > max * 0.8 && <small className="bf-count" aria-hidden="true">{v.length}/{max}</small>}
      </label>
      {multiline ? (
        <textarea id={id} rows={rows} maxLength={max} placeholder={placeholder} value={v} aria-describedby={hintId} onChange={(e) => onChange(e.target.value)} />
      ) : (
        <input id={id} maxLength={max} placeholder={placeholder} value={v} aria-describedby={hintId} onChange={(e) => onChange(e.target.value)} />
      )}
      {hint && <small id={hintId} className="bf-hint">{hint}</small>}
    </div>
  )
}

function NumberInput({ spec, value, onChange }: { spec: Extract<FieldSpec, { kind: "number" }>; value?: number; onChange: (v: number) => void }) {
  const id = useId()
  const [text, setText] = useState(String(value ?? spec.min))
  useEffect(() => setText(String(value ?? spec.min)), [value, spec.min])
  return (
    <div className="bf-field">
      <label className="bf-label" htmlFor={id}>
        {spec.label}
      </label>
      <input
        id={id}
        type="number"
        inputMode="numeric"
        min={spec.min}
        max={spec.max}
        step={spec.step ?? 1}
        value={text}
        aria-describedby={spec.hint ? `${id}-hint` : undefined}
        onChange={(e) => {
          setText(e.target.value)
          const n = Math.round(Number(e.target.value))
          if (Number.isFinite(n) && n >= spec.min && n <= spec.max) onChange(n)
        }}
        onBlur={() => setText(String(value ?? spec.min))}
      />
      {spec.hint && <small id={`${id}-hint`} className="bf-hint">{spec.hint}</small>}
    </div>
  )
}

export function Toggle({ label, value, onChange, hint }: { label: string; value?: boolean; onChange: (v: boolean) => void; hint?: string }) {
  return (
    <label className="bf-toggle">
      <input type="checkbox" checked={Boolean(value)} onChange={(e) => onChange(e.target.checked)} />
      <span className="bf-switch" aria-hidden="true" />
      <span>
        {label}
        {hint && <small className="bf-hint">{hint}</small>}
      </span>
    </label>
  )
}

export function Select<T extends string>({ label, value, options, onChange }: { label: string; value?: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void }) {
  return (
    <label className="bf-field">
      <span className="bf-label">{label}</span>
      <select value={value ?? ""} onChange={(e) => onChange(e.target.value as T)}>
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </label>
  )
}

export function ColorInput({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const [text, setText] = useState(value)
  // Follow outside changes (presets, undo) without remounting (which would close the picker).
  useEffect(() => setText(value), [value])
  const valid = /^#[0-9a-fA-F]{6}$/.test(text)
  return (
    <label className="bf-field bf-color">
      <span className="bf-label">{label}</span>
      <span className="bf-color-row">
        <input type="color" value={value} aria-label={`${label} colour picker`} onChange={(e) => { setText(e.target.value); onChange(e.target.value) }} />
        <input
          value={text}
          maxLength={7}
          aria-invalid={!valid}
          onChange={(e) => {
            setText(e.target.value)
            if (/^#[0-9a-fA-F]{6}$/.test(e.target.value)) onChange(e.target.value.toLowerCase())
          }}
          onBlur={() => setText(value)}
        />
      </span>
    </label>
  )
}

export function ImageInput({ label, value, onChange, slug, hint }: { label: string; value?: string; onChange: (v: string) => void; slug: string; hint?: string }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  return (
    <div className="bf-field">
      <span className="bf-label">{label}</span>
      <div className="bf-image">
        {value ? <img src={value} alt="" /> : <span className="bf-image-empty"><Icon name="Image" size={20} /></span>}
        <span className="bf-image-actions">
          <label className="btn btn-secondary btn-sm">
            {busy ? "Uploading…" : value ? "Replace" : "Upload"}
            <input
              type="file"
              accept={ACCEPT_IMAGES}
              hidden
              disabled={busy}
              onChange={async (e) => {
                const file = e.target.files?.[0]
                e.target.value = ""
                if (!file) return
                if (file.size > 5 * 1024 * 1024) return setErr("Images must be 5 MB or smaller.")
                setBusy(true)
                setErr(null)
                try {
                  const r = await uploadFile(slug, file, "branding")
                  if (r.publicUrl) onChange(r.publicUrl)
                } catch (x) {
                  setErr(errorMessage(x))
                } finally {
                  setBusy(false)
                }
              }}
            />
          </label>
          {value && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onChange("")}>
              Remove
            </button>
          )}
        </span>
      </div>
      {hint && <small className="bf-hint">{hint}</small>}
      {err && <small className="field-error">{err}</small>}
    </div>
  )
}

export function IconPicker({ value, onChange }: { value?: IconName; onChange: (v: IconName) => void }) {
  return <Select label="Icon" value={value ?? "book"} options={ICONS.map((i) => [i, i[0].toUpperCase() + i.slice(1)] as const)} onChange={onChange} />
}

const TONE_LABEL: Record<(typeof TONES)[number], string> = { coral: "Coral", teal: "Teal", blue: "Blue", violet: "Violet", amber: "Amber" }

// ── Links ────────────────────────────────────────────────────────────────────
const KIND_LABEL: Record<SiteLink["kind"], string> = {
  none: "Nothing",
  enquiry: "Open the enquiry form",
  batches: "Upcoming batches",
  page: "A page of your website",
  section: "A section of your website",
  login: "Student login",
  signup: "Student sign-up",
  url: "Another website / phone / email",
}

export function LinkPicker({ label = "Goes to", value, onChange, doc }: { label?: string; value?: SiteLink; onChange: (v: SiteLink) => void; doc: SiteDoc }) {
  const v = value ?? { kind: "none" }
  const setKind = (kind: SiteLink["kind"]) => {
    if (kind === "page") onChange({ kind, pageId: doc.pages[0].id })
    else if (kind === "section") onChange({ kind, sectionId: doc.pages[0].sections[0]?.id ?? "" })
    else if (kind === "url") onChange({ kind, href: "https://" })
    else onChange({ kind } as SiteLink)
  }
  return (
    <div className="bf-link">
      <Select label={label} value={v.kind} options={(Object.keys(KIND_LABEL) as SiteLink["kind"][]).map((k) => [k, KIND_LABEL[k]] as const)} onChange={setKind} />
      {v.kind === "page" && (
        <Select label="Page" value={v.pageId} options={doc.pages.map((p) => [p.id, p.title] as const)} onChange={(pageId) => onChange({ kind: "page", pageId })} />
      )}
      {v.kind === "section" && (
        <Select
          label="Section"
          value={v.sectionId}
          options={doc.pages.flatMap((p) => p.sections.map((s) => [s.id, `${p.title} › ${SECTION_LABELS[s.type]}${"heading" in s.props && s.props.heading ? `: ${String(s.props.heading).replace(/\*/g, "").slice(0, 30)}` : ""}`] as const))}
          onChange={(sectionId) => onChange({ kind: "section", sectionId })}
        />
      )}
      {v.kind === "url" && (
        <>
          <TextInput
            label="Address"
            value={v.href}
            max={500}
            placeholder="https://… or tel:+91… or mailto:…"
            onChange={(href) => onChange({ ...v, href: href.trim() })}
            hint={/^(https?:\/\/\S+|mailto:\S+|tel:\+?[0-9 ()-]{3,20}|\/\S*)$/.test(v.href) ? undefined : "Start with https://, tel: or mailto:"}
          />
          <Toggle label="Open in a new tab" value={v.newTab} onChange={(newTab) => onChange({ ...v, newTab })} />
        </>
      )}
    </div>
  )
}

export function ButtonInput({ label, value, onChange, doc }: { label: string; value?: Btn; onChange: (v: Btn) => void; doc: SiteDoc }) {
  const v = value ?? {}
  return (
    <fieldset className="bf-group">
      <legend>{label}</legend>
      <TextInput label="Button text" value={v.label} max={60} placeholder="Leave empty to hide the button" onChange={(l) => onChange({ ...v, label: l })} />
      {v.label && <LinkPicker value={v.link} doc={doc} onChange={(link) => onChange({ ...v, link })} />}
    </fieldset>
  )
}

// ── Field specs (one per section type, see inspector.tsx) ───────────────────
export type FieldSpec =
  | { kind: "text"; k: string; label: string; max: number; placeholder?: string; hint?: string }
  | { kind: "textarea"; k: string; label: string; max: number; rows?: number; hint?: string }
  | { kind: "image"; k: string; label: string; hint?: string }
  | { kind: "button"; k: string; label: string }
  | { kind: "select"; k: string; label: string; options: readonly (readonly [string, string])[] }
  | { kind: "toggle"; k: string; label: string; hint?: string }
  | { kind: "number"; k: string; label: string; min: number; max: number; step?: number; hint?: string }
  | { kind: "icon"; k: string }
  | { kind: "tone"; k: string }
  | { kind: "strings"; k: string; label: string; max: number; itemMax: number; addLabel: string }
  | { kind: "list"; k: string; label: string; max: number; addLabel: string; title: (item: Record<string, unknown>) => string; fields: FieldSpec[]; make: () => Record<string, unknown> }
  | { kind: "group"; k: string; label: string; fields: FieldSpec[] }
  | { kind: "note"; text: string }

type Obj = Record<string, unknown>

export function Fields({ specs, value, onChange, doc, slug }: { specs: FieldSpec[]; value: Obj; onChange: (v: Obj) => void; doc: SiteDoc; slug: string }) {
  const set = (k: string, v: unknown) => onChange({ ...value, [k]: v })
  return (
    <>
      {specs.map((f, i) => {
        switch (f.kind) {
          case "note":
            return <p key={i} className="bf-note">{f.text}</p>
          case "text":
            return <TextInput key={f.k} label={f.label} max={f.max} placeholder={f.placeholder} hint={f.hint} value={value[f.k] as string} onChange={(v) => set(f.k, v)} />
          case "textarea":
            return <TextInput key={f.k} multiline rows={f.rows} label={f.label} max={f.max} hint={f.hint} value={value[f.k] as string} onChange={(v) => set(f.k, v)} />
          case "image":
            return <ImageInput key={f.k} slug={slug} label={f.label} hint={f.hint} value={value[f.k] as string} onChange={(v) => set(f.k, v)} />
          case "button":
            return <ButtonInput key={f.k} label={f.label} doc={doc} value={value[f.k] as Btn} onChange={(v) => set(f.k, v)} />
          case "select":
            return <Select key={f.k} label={f.label} options={f.options} value={value[f.k] as string} onChange={(v) => set(f.k, v)} />
          case "toggle":
            return <Toggle key={f.k} label={f.label} hint={f.hint} value={value[f.k] as boolean} onChange={(v) => set(f.k, v)} />
          case "number":
            return <NumberInput key={f.k} spec={f} value={value[f.k] as number | undefined} onChange={(v) => set(f.k, v)} />
          case "icon":
            return <IconPicker key={f.k} value={value[f.k] as IconName} onChange={(v) => set(f.k, v)} />
          case "tone":
            return <Select key={f.k} label="Colour" value={(value[f.k] as string) ?? "coral"} options={TONES.map((t) => [t, TONE_LABEL[t]] as const)} onChange={(v) => set(f.k, v)} />
          case "group":
            return (
              <fieldset key={f.k} className="bf-group">
                <legend>{f.label}</legend>
                <Fields specs={f.fields} value={(value[f.k] as Obj) ?? {}} onChange={(v) => set(f.k, v)} doc={doc} slug={slug} />
              </fieldset>
            )
          case "strings":
            return <StringList key={f.k} label={f.label} max={f.max} itemMax={f.itemMax} addLabel={f.addLabel} value={(value[f.k] as string[]) ?? []} onChange={(v) => set(f.k, v)} />
          case "list":
            return <ItemList key={f.k} spec={f} value={(value[f.k] as Obj[]) ?? []} onChange={(v) => set(f.k, v)} doc={doc} slug={slug} />
          default:
            return null
        }
      })}
    </>
  )
}

/** Short labels like "CBSE", "JEE" (drag to reorder). */
function StringList({ label, max, itemMax, addLabel, value, onChange }: { label: string; max: number; itemMax: number; addLabel: string; value: string[]; onChange: (v: string[]) => void }) {
  // Stable ids that travel with each label when it is dragged.
  const [keys, setKeys] = useState<string[]>(() => value.map(() => newId("k")))
  const ids = value.map((_, i) => keys[i] ?? `k-${i}`)
  useEffect(() => {
    if (keys.length !== value.length) setKeys((k) => (value.length > k.length ? [...k, ...value.slice(k.length).map(() => newId("k"))] : k.slice(0, value.length)))
  }, [value.length, keys.length])
  const rows = value.map((text, i) => ({ id: ids[i], text }))
  return (
    <div className="bf-field">
      <span className="bf-label">{label}</span>
      <SortableList
        items={rows}
        onMove={(a, b) => {
          setKeys(move(ids, a, b))
          onChange(move(value, a, b))
        }}
        render={(r, i, h) => (
          <div className="bf-string-row">
            <Handle h={h} label={r.text || "item"} />
            <input aria-label={`${label} ${i + 1}`} maxLength={itemMax} value={r.text} onChange={(e) => onChange(value.map((x, j) => (j === i ? e.target.value : x)))} />
            <button type="button" className="icon-btn" aria-label="Remove" onClick={() => {
              setKeys(ids.filter((_, j) => j !== i))
              onChange(value.filter((_, j) => j !== i))
            }}>
              <Icon name="X" size={15} />
            </button>
          </div>
        )}
      />
      {value.length < max && (
        <button type="button" className="bf-add" onClick={() => onChange([...value, ""])}>
          <Icon name="Plus" size={15} /> {addLabel}
        </button>
      )}
    </div>
  )
}

/** Cards, people, questions…: expandable rows, drag to reorder. */
function ItemList({ spec, value, onChange, doc, slug }: { spec: Extract<FieldSpec, { kind: "list" }>; value: Obj[]; onChange: (v: Obj[]) => void; doc: SiteDoc; slug: string }) {
  const [open, setOpen] = useState<string | null>(null)
  const missing = value.some((it) => !(typeof it.id === "string" && it.id))
  const items = (missing ? value.map((it) => (typeof it.id === "string" && it.id ? it : { ...it, id: newId("i") })) : value) as (Obj & { id: string })[]
  const commit = (next: Obj[]) => onChange(next)
  // Older content without ids: give every item one, once.
  useEffect(() => {
    if (missing) onChange(items)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missing])
  return (
    <div className="bf-field">
      <span className="bf-label">
        {spec.label} <small className="bf-count">{items.length}/{spec.max}</small>
      </span>
      <SortableList
        items={items}
        onMove={(a, b) => commit(move(items, a, b))}
        render={(it, i, h) => (
          <div className={`bf-item${open === it.id ? " open" : ""}`}>
            <div className="bf-item-head">
              <Handle h={h} label={spec.title(it) || `Item ${i + 1}`} />
              <button type="button" className="bf-item-title" aria-expanded={open === it.id} onClick={() => setOpen(open === it.id ? null : it.id)}>
                {spec.title(it) || `Item ${i + 1}`}
                <Icon name={open === it.id ? "ChevronUp" : "ChevronDown"} size={15} />
              </button>
              <button type="button" className="icon-btn" aria-label="Duplicate" title="Duplicate" disabled={items.length >= spec.max} onClick={() => commit([...items.slice(0, i + 1), { ...structuredClone(it), id: newId("i") }, ...items.slice(i + 1)])}>
                <Icon name="Copy" size={14} />
              </button>
              <button type="button" className="icon-btn" aria-label="Remove" title="Remove" onClick={() => commit(items.filter((_, j) => j !== i))}>
                <Icon name="Trash2" size={14} />
              </button>
            </div>
            {open === it.id && (
              <div className="bf-item-body">
                <Fields specs={spec.fields} value={it} onChange={(v) => commit(items.map((x, j) => (j === i ? v : x)))} doc={doc} slug={slug} />
              </div>
            )}
          </div>
        )}
      />
      {items.length < spec.max && (
        <button
          type="button"
          className="bf-add"
          onClick={() => {
            const it = { ...spec.make(), id: newId("i") }
            commit([...items, it])
            setOpen(it.id)
          }}
        >
          <Icon name="Plus" size={15} /> {spec.addLabel}
        </button>
      )}
    </div>
  )
}
