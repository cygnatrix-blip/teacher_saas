/**
 * Admin → Website: drag-and-drop website builder for institute owners.
 *
 *  left    Sections of the page (drag to reorder, show/hide, duplicate, delete, add),
 *          Pages, Menu (with sub-menus), Theme, Header & footer
 *  centre  live preview at desktop / tablet / phone width (click a section to edit it)
 *  right   the selected section's fields
 *
 * Changes autosave as a draft (PUT /admin/site/draft). Visitors see them only after
 * "Publish". Undo / redo with the buttons or Ctrl+Z / Ctrl+Shift+Z.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Badge, Button, Icon, useApp } from "../app/ui"
import { useTenantCall } from "../app/portal"
import { useTenantBase, useTenantSlug } from "../app/tenant-router"
import { ApiError, errorMessage } from "../app/api"
import { SECTION_CATALOG, defaultSiteDoc, makeSection, newId } from "./defaults"
import { ButtonInput, ColorInput, Fields, Handle, ImageInput, LinkPicker, Select, SortableList, TextInput, Toggle, move } from "./fields"
import { SECTION_FIELDS } from "./inspector"
import { SECTION_LABELS, SiteView, pagePath } from "./render"
import { FONTS, RESERVED_SLUGS, type MenuItem, type Section, type SiteDoc, type SitePage } from "./types"
import "./editor.css"

type Device = "desktop" | "tablet" | "phone"
const DEVICE_WIDTH: Record<Device, number> = { desktop: 1280, tablet: 820, phone: 390 }
type Panel = "sections" | "pages" | "menu" | "theme" | "chrome"
type SaveState = "saved" | "dirty" | "saving" | "error"

interface SiteResponse {
  draft: SiteDoc | null
  published: SiteDoc | null
  publishedAt: string | null
  hasUnpublished: boolean
}

const PRESETS: { name: string; primary: string; secondary: string; accent: string; background: string }[] = [
  { name: "Coral & navy", primary: "#ed7555", secondary: "#10223e", accent: "#23857c", background: "#fffdf8" },
  { name: "Ocean", primary: "#2563eb", secondary: "#0f1f3d", accent: "#0ea5a4", background: "#f8fafc" },
  { name: "Forest", primary: "#15803d", secondary: "#14281d", accent: "#ca8a04", background: "#fbfaf5" },
  { name: "Royal", primary: "#7c3aed", secondary: "#1e1b4b", accent: "#db2777", background: "#fcfbff" },
  { name: "Saffron", primary: "#ea580c", secondary: "#3b1d0a", accent: "#0d9488", background: "#fffaf3" },
  { name: "Slate", primary: "#0f766e", secondary: "#1f2937", accent: "#b45309", background: "#ffffff" },
]

const slugify = (s: string) =>
  s.toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-").replace(/-+/g, "-").slice(0, 60)

/** Undo/redo history; quick successive edits to the same field are merged. */
function useHistory(initial: SiteDoc | null) {
  const [state, setState] = useState<{ past: SiteDoc[]; now: SiteDoc | null; future: SiteDoc[] }>({ past: [], now: initial, future: [] })
  const last = useRef<{ key: string; at: number }>({ key: "", at: 0 })
  const set = useCallback((fn: (d: SiteDoc) => SiteDoc, key = "") => {
    setState((s) => {
      if (!s.now) return s
      const next = fn(structuredClone(s.now))
      const now = Date.now()
      const merge = key && key === last.current.key && now - last.current.at < 900
      last.current = { key, at: now }
      return { past: merge ? s.past : [...s.past, s.now].slice(-80), now: next, future: [] }
    })
  }, [])
  const reset = useCallback((doc: SiteDoc) => setState({ past: [], now: doc, future: [] }), [])
  const undo = useCallback(() => setState((s) => (s.past.length && s.now ? { past: s.past.slice(0, -1), now: s.past[s.past.length - 1], future: [s.now, ...s.future] } : s)), [])
  const redo = useCallback(() => setState((s) => (s.future.length && s.now ? { past: [...s.past, s.now], now: s.future[0], future: s.future.slice(1) } : s)), [])
  return { doc: state.now, set, reset, undo, redo, canUndo: state.past.length > 0, canRedo: state.future.length > 0 }
}

export function WebsiteBuilder() {
  const { tenant, toast } = useApp()
  const call = useTenantCall()
  const slug = useTenantSlug()!
  const base = useTenantBase()
  const h = useHistory(null)
  const doc = h.doc
  const [server, setServer] = useState<SiteResponse | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [pageId, setPageId] = useState("home")
  const [selected, setSelected] = useState<string | null>(null)
  const [panel, setPanel] = useState<Panel>("sections")
  const [device, setDevice] = useState<Device>("desktop")
  const [save, setSave] = useState<{ state: SaveState; error?: string }>({ state: "saved" })
  const [hasUnpublished, setHasUnpublished] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [adding, setAdding] = useState(false)
  const [mobileView, setMobileView] = useState<"edit" | "preview">("edit")
  const firstDoc = useRef<SiteDoc | null>(null)

  // ── Load ──
  useEffect(() => {
    let alive = true
    call<SiteResponse>("GET", "/admin/site")
      .then((r) => {
        if (!alive) return
        const start = r.draft ?? r.published ?? defaultSiteDoc(tenant)
        firstDoc.current = start
        h.reset(start)
        setServer(r)
        setHasUnpublished(r.hasUnpublished || !r.published)
        setPageId(start.pages.find((p) => p.slug === "")?.id ?? start.pages[0].id)
      })
      .catch((e) => alive && setLoadError(errorMessage(e)))
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ── Autosave the draft ──
  useEffect(() => {
    if (!doc || doc === firstDoc.current) return
    setSave({ state: "dirty" })
    const t = setTimeout(async () => {
      setSave({ state: "saving" })
      try {
        await call("PUT", "/admin/site/draft", { doc })
        setSave({ state: "saved" })
        setHasUnpublished(true)
      } catch (e) {
        setSave({ state: "error", error: e instanceof ApiError ? e.message : errorMessage(e) })
      }
    }, 900)
    return () => clearTimeout(t)
  }, [doc, call])

  // Warn before leaving with unsaved edits.
  useEffect(() => {
    if (save.state === "saved") return
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ""
    }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [save.state])

  // Ctrl+Z / Ctrl+Shift+Z (not while typing in a field: the browser undoes the text there).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "z") return
      const el = e.target as HTMLElement
      if (el.closest("input, textarea, select")) return
      e.preventDefault()
      if (e.shiftKey) h.redo()
      else h.undo()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [h])

  const page = doc?.pages.find((p) => p.id === pageId) ?? doc?.pages[0]
  const section = page?.sections.find((s) => s.id === selected) ?? null

  const updatePage = useCallback(
    (fn: (p: SitePage) => SitePage, key?: string) => h.set((d) => ({ ...d, pages: d.pages.map((p) => (p.id === pageId ? fn(p) : p)) }), key),
    [h, pageId],
  )
  const updateSection = (id: string, fn: (s: Section) => Section, key?: string) =>
    updatePage((p) => ({ ...p, sections: p.sections.map((s) => (s.id === id ? fn(s) : s)) }), key)

  const select = (id: string | null) => {
    setSelected(id)
    if (id) {
      setPanel("sections")
      requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "nearest" }))
    }
  }

  const addSection = (type: Section["type"]) => {
    const s = makeSection(type, tenant)
    updatePage((p) => {
      const at = selected ? p.sections.findIndex((x) => x.id === selected) + 1 : p.sections.length
      const list = [...p.sections]
      list.splice(at > 0 ? at : list.length, 0, s)
      return { ...p, sections: list }
    })
    setAdding(false)
    select(s.id)
    setMobileView("edit")
  }

  const publish = async () => {
    if (!doc) return
    setPublishing(true)
    try {
      if (save.state !== "saved" || !server?.draft) await call("PUT", "/admin/site/draft", { doc })
      setSave({ state: "saved" })
      await call("POST", "/admin/site/publish")
      setHasUnpublished(false)
      setServer((s) => (s ? { ...s, published: doc, draft: doc } : s))
      toast("Your website is live")
    } catch (e) {
      toast(e instanceof ApiError ? e.message : errorMessage(e))
    } finally {
      setPublishing(false)
    }
  }

  const discard = async () => {
    if (!server?.published || !window.confirm("Throw away all changes since you last published?")) return
    try {
      await call("POST", "/admin/site/discard")
      firstDoc.current = server.published
      h.reset(server.published)
      setSave({ state: "saved" })
      setHasUnpublished(false)
      setSelected(null)
      toast("Changes discarded")
    } catch (e) {
      toast(errorMessage(e))
    }
  }

  if (loadError) return <p className="field-error">Couldn’t load your website: {loadError}</p>
  if (!doc || !page) return <p className="loading-line">Loading the website editor…</p>

  const liveUrl = pagePath(base, page)
  return (
    <div className={`builder builder-mobile-${mobileView}`}>
      {/* ── Top bar ── */}
      <div className="builder-bar">
        <div className="builder-bar-left">
          <strong className="builder-title">Website</strong>
          <label className="builder-page-pick">
            <span className="sr-only">Page</span>
            <select value={page.id} onChange={(e) => { setPageId(e.target.value); setSelected(null) }}>
              {doc.pages.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}{p.slug === "" ? " (home)" : ""}
                </option>
              ))}
            </select>
          </label>
          <div className="builder-devices" role="group" aria-label="Preview size">
            {(["desktop", "tablet", "phone"] as Device[]).map((d) => (
              <button key={d} type="button" className={device === d ? "active" : ""} aria-pressed={device === d} title={d[0].toUpperCase() + d.slice(1)} onClick={() => setDevice(d)}>
                <Icon name={d === "desktop" ? "Monitor" : d === "tablet" ? "Tablet" : "Smartphone"} size={16} />
              </button>
            ))}
          </div>
        </div>
        <div className="builder-bar-right">
          <SaveBadge state={save.state} error={save.error} />
          <button type="button" className="icon-btn" title="Undo (Ctrl+Z)" aria-label="Undo" disabled={!h.canUndo} onClick={h.undo}>
            <Icon name="Undo2" size={17} />
          </button>
          <button type="button" className="icon-btn" title="Redo (Ctrl+Shift+Z)" aria-label="Redo" disabled={!h.canRedo} onClick={h.redo}>
            <Icon name="Redo2" size={17} />
          </button>
          {server?.published && hasUnpublished && (
            <Button variant="ghost" onClick={() => void discard()}>
              Discard
            </Button>
          )}
          <a className="btn btn-secondary builder-view" href={liveUrl} target="_blank" rel="noopener noreferrer">
            <Icon name="ExternalLink" size={15} /> <span>View site</span>
          </a>
          <Button icon="Rocket" disabled={publishing || save.state === "saving" || save.state === "error" || !hasUnpublished} onClick={() => void publish()}>
            {publishing ? "Publishing…" : hasUnpublished ? "Publish" : "Published"}
          </Button>
        </div>
      </div>
      {save.state === "error" && <p className="builder-error" role="alert">Not saved: {save.error}</p>}

      <div className="builder-mobile-switch" role="tablist" aria-label="Editor view">
        <button type="button" role="tab" aria-selected={mobileView === "edit"} className={mobileView === "edit" ? "active" : ""} onClick={() => setMobileView("edit")}>
          <Icon name="PencilLine" size={15} /> Edit
        </button>
        <button type="button" role="tab" aria-selected={mobileView === "preview"} className={mobileView === "preview" ? "active" : ""} onClick={() => setMobileView("preview")}>
          <Icon name="Eye" size={15} /> Preview
        </button>
      </div>

      <div className={`builder-body${section ? " has-inspector" : ""}`}>
        {/* ── Left: panels ── */}
        <aside className="builder-side" aria-label="Website parts">
          <nav className="builder-tabs" aria-label="Edit">
            {([
              ["sections", "Sections", "LayoutList"],
              ["pages", "Pages", "Files"],
              ["menu", "Menu", "Menu"],
              ["theme", "Theme", "Palette"],
              ["chrome", "Header & footer", "PanelTop"],
            ] as const).map(([k, label, icon]) => (
              <button key={k} type="button" className={panel === k ? "active" : ""} aria-pressed={panel === k} onClick={() => setPanel(k)}>
                <Icon name={icon} size={16} />
                <span>{label}</span>
              </button>
            ))}
          </nav>
          <div className="builder-panel">
            {panel === "sections" && (
              <SectionsPanel
                page={page}
                selected={selected}
                onSelect={select}
                onAdd={() => setAdding(true)}
                onMove={(a, b) => updatePage((p) => ({ ...p, sections: move(p.sections, a, b) }))}
                onToggle={(id) => updateSection(id, (s) => ({ ...s, hidden: !s.hidden }) as Section)}
                onDuplicate={(id) =>
                  updatePage((p) => {
                    const i = p.sections.findIndex((s) => s.id === id)
                    const copy = { ...structuredClone(p.sections[i]), id: newId("s") }
                    return { ...p, sections: [...p.sections.slice(0, i + 1), copy, ...p.sections.slice(i + 1)] }
                  })
                }
                onDelete={(id) => {
                  if (!window.confirm("Delete this section? You can undo this.")) return
                  updatePage((p) => ({ ...p, sections: p.sections.filter((s) => s.id !== id) }))
                  if (selected === id) setSelected(null)
                }}
              />
            )}
            {panel === "pages" && <PagesPanel doc={doc} set={h.set} current={page.id} onOpen={(id) => { setPageId(id); setSelected(null); setPanel("sections") }} />}
            {panel === "menu" && <MenuPanel doc={doc} set={h.set} />}
            {panel === "theme" && <ThemePanel doc={doc} set={h.set} slug={slug} />}
            {panel === "chrome" && <ChromePanel doc={doc} set={h.set} />}
          </div>
        </aside>

        {/* ── Centre: preview ── */}
        <Preview device={device}>
          <SiteView
            doc={doc}
            page={page}
            ctx={{ base, slug, instituteName: tenant.title, batches: tenant.courses ?? [], mode: "edit", selectedId: selected, onSelect: select }}
          />
        </Preview>

        {/* ── Right: the selected section ── */}
        {section && (
          <aside className="builder-inspector" aria-label={`Edit ${SECTION_LABELS[section.type]}`}>
            <div className="builder-inspector-head">
              <div>
                <small>Editing</small>
                <strong>{SECTION_LABELS[section.type]}</strong>
              </div>
              <button type="button" className="icon-btn" aria-label="Close" onClick={() => setSelected(null)}>
                <Icon name="X" size={17} />
              </button>
            </div>
            <div className="builder-inspector-body">
              <Toggle label="Hide this section" hint="Hidden sections stay in the editor but visitors don’t see them." value={section.hidden} onChange={(hidden) => updateSection(section.id, (s) => ({ ...s, hidden }) as Section)} />
              <Fields
                specs={SECTION_FIELDS[section.type]}
                value={section.props as Record<string, unknown>}
                onChange={(props) => updateSection(section.id, (s) => ({ ...s, props }) as Section, `sec:${section.id}`)}
                doc={doc}
                slug={slug}
              />
            </div>
          </aside>
        )}
      </div>

      {adding && <AddSectionDialog onClose={() => setAdding(false)} onAdd={addSection} />}
    </div>
  )
}

function SaveBadge({ state, error }: { state: SaveState; error?: string }) {
  const map = { saved: ["success", "Draft saved"], dirty: ["neutral", "Editing…"], saving: ["neutral", "Saving…"], error: ["danger", "Not saved"] } as const
  const [tone, text] = map[state]
  return (
    <span className="builder-save" title={error} aria-live="polite">
      <Badge tone={tone}>{text}</Badge>
    </span>
  )
}

/** The site at a real device width, zoomed to fit the space available. */
function Preview({ device, children }: { device: Device; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [avail, setAvail] = useState(1000)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setAvail(e.contentRect.width))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const width = DEVICE_WIDTH[device]
  const zoom = Math.min(1, Math.max(0.25, (avail - 24) / width))
  return (
    <section className="builder-canvas" ref={ref} aria-label="Preview">
      <div className={`builder-frame builder-frame-${device}`} style={{ width, zoom }}>
        {children}
      </div>
    </section>
  )
}

// ── Sections panel ─────────────────────────────────────────────────────────
function SectionsPanel({ page, selected, onSelect, onAdd, onMove, onToggle, onDuplicate, onDelete }: {
  page: SitePage
  selected: string | null
  onSelect: (id: string) => void
  onAdd: () => void
  onMove: (from: number, to: number) => void
  onToggle: (id: string) => void
  onDuplicate: (id: string) => void
  onDelete: (id: string) => void
}) {
  return (
    <>
      <div className="builder-panel-head">
        <h3>{page.title}</h3>
        <p>Drag sections to change their order. Click one to edit it.</p>
      </div>
      <SortableList
        items={page.sections}
        onMove={onMove}
        render={(s, _i, h) => {
          const title = "heading" in s.props && s.props.heading ? String(s.props.heading).replace(/\*/g, "") : "headline" in s.props && s.props.headline ? String(s.props.headline).replace(/\*/g, "") : ""
          return (
            <div className={`section-row${selected === s.id ? " selected" : ""}${s.hidden ? " hidden" : ""}`}>
              <Handle h={h} label={SECTION_LABELS[s.type]} />
              <button type="button" className="section-row-main" onClick={() => onSelect(s.id)} aria-current={selected === s.id}>
                <strong>{SECTION_LABELS[s.type]}</strong>
                {title && <small>{title.split("\n")[0].slice(0, 48)}</small>}
              </button>
              <button type="button" className="icon-btn" title={s.hidden ? "Show" : "Hide"} aria-label={s.hidden ? "Show section" : "Hide section"} onClick={() => onToggle(s.id)}>
                <Icon name={s.hidden ? "EyeOff" : "Eye"} size={15} />
              </button>
              <button type="button" className="icon-btn" title="Duplicate" aria-label="Duplicate section" onClick={() => onDuplicate(s.id)} disabled={page.sections.length >= 40}>
                <Icon name="Copy" size={15} />
              </button>
              <button type="button" className="icon-btn" title="Delete" aria-label="Delete section" onClick={() => onDelete(s.id)}>
                <Icon name="Trash2" size={15} />
              </button>
            </div>
          )
        }}
      />
      <button type="button" className="bf-add big" onClick={onAdd} disabled={page.sections.length >= 40}>
        <Icon name="Plus" size={16} /> Add a section
      </button>
    </>
  )
}

function AddSectionDialog({ onClose, onAdd }: { onClose: () => void; onAdd: (t: Section["type"]) => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose()
    document.addEventListener("keydown", k)
    return () => document.removeEventListener("keydown", k)
  }, [onClose])
  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <div className="builder-library" role="dialog" aria-modal="true" aria-labelledby="lib-title" onClick={(e) => e.stopPropagation()}>
        <div className="builder-library-head">
          <h2 id="lib-title">Add a section</h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <Icon name="X" size={18} />
          </button>
        </div>
        <p className="builder-library-sub">It’s added below the section you selected. Drag it anywhere afterwards.</p>
        <div className="builder-library-grid">
          {SECTION_CATALOG.map((c) => (
            <button key={c.type} type="button" onClick={() => onAdd(c.type)}>
              <span className="builder-library-icon">
                <Icon name={c.icon} size={20} />
              </span>
              <strong>{c.label}</strong>
              <small>{c.description}</small>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

// ── Pages panel ─────────────────────────────────────────────────────────────
type SetDoc = (fn: (d: SiteDoc) => SiteDoc, key?: string) => void

function uniqueSlug(doc: SiteDoc, wanted: string, exceptId?: string) {
  let base = slugify(wanted) || "page"
  if (RESERVED_SLUGS.includes(base)) base = `${base}-page`
  let s = base
  for (let n = 2; doc.pages.some((p) => p.slug === s && p.id !== exceptId); n++) s = `${base}-${n}`
  return s
}

function PagesPanel({ doc, set, current, onOpen }: { doc: SiteDoc; set: SetDoc; current: string; onOpen: (id: string) => void }) {
  const [editing, setEditing] = useState<string | null>(null)
  const addPage = () => {
    const id = newId("pg")
    set((d) => {
      const title = "New page"
      const p: SitePage = { id, title, slug: uniqueSlug(d, title), sections: [makeSection("richText")] }
      return { ...d, pages: [...d.pages, p], menu: d.menu.length < 12 ? [...d.menu, { id: newId("m"), label: title, link: { kind: "page", pageId: id } }] : d.menu }
    })
    setEditing(id)
  }
  return (
    <>
      <div className="builder-panel-head">
        <h3>Pages</h3>
        <p>Your home page plus any extra pages (About us, Admissions…). New pages are added to the menu.</p>
      </div>
      <SortableList
        items={doc.pages}
        onMove={(a, b) => set((d) => ({ ...d, pages: move(d.pages, a, b) }))}
        render={(p, _i, h) => (
          <div className={`page-row${p.id === current ? " selected" : ""}`}>
            <div className="page-row-head">
              <Handle h={h} label={p.title} />
              <button type="button" className="section-row-main" onClick={() => onOpen(p.id)}>
                <strong>{p.title}</strong>
                <small>/{p.slug || ""}{p.slug === "" ? " (home)" : ""}</small>
              </button>
              <button type="button" className="icon-btn" aria-label={`Page settings: ${p.title}`} title="Settings" onClick={() => setEditing(editing === p.id ? null : p.id)}>
                <Icon name="Settings2" size={15} />
              </button>
              {p.slug !== "" && (
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`Delete page ${p.title}`}
                  title="Delete"
                  onClick={() => {
                    if (!window.confirm(`Delete the page “${p.title}”? Menu links to it are removed too. You can undo this.`)) return
                    set((d) => removePage(d, p.id))
                    if (current === p.id) onOpen(doc.pages.find((x) => x.slug === "")!.id)
                  }}
                >
                  <Icon name="Trash2" size={15} />
                </button>
              )}
            </div>
            {editing === p.id && (
              <div className="bf-item-body">
                <TextInput
                  label="Page name"
                  max={80}
                  value={p.title}
                  onChange={(title) => set((d) => renamePage(d, p.id, title), `pt:${p.id}`)}
                />
                {p.slug !== "" && (
                  <TextInput
                    label="Page address"
                    max={60}
                    value={p.slug}
                    hint={RESERVED_SLUGS.includes(p.slug) ? "This address is used by Classora. Pick another." : "Lower-case letters, numbers and dashes."}
                    onChange={(v) => set((d) => ({ ...d, pages: d.pages.map((x) => (x.id === p.id ? { ...x, slug: slugify(v) || x.slug } : x)) }), `ps:${p.id}`)}
                  />
                )}
                <TextInput
                  label="Search engine description"
                  multiline
                  max={300}
                  value={p.description}
                  hint="Shown by Google under the page title."
                  onChange={(description) => set((d) => ({ ...d, pages: d.pages.map((x) => (x.id === p.id ? { ...x, description } : x)) }), `pd:${p.id}`)}
                />
              </div>
            )}
          </div>
        )}
      />
      <button type="button" className="bf-add big" onClick={addPage} disabled={doc.pages.length >= 20}>
        <Icon name="Plus" size={16} /> Add a page
      </button>
    </>
  )
}

/** Rename a page; menu links that still use its old name follow along. */
function renamePage(d: SiteDoc, id: string, title: string): SiteDoc {
  const old = d.pages.find((p) => p.id === id)?.title
  const follow = (m: MenuItem): MenuItem => (m.link.kind === "page" && m.link.pageId === id && m.label === old ? { ...m, label: title.slice(0, 40) } : m)
  return {
    ...d,
    pages: d.pages.map((x) => (x.id === id ? { ...x, title } : x)),
    menu: d.menu.map((m) => ({ ...follow(m), children: m.children?.map(follow) })),
    footer: { ...d.footer, columns: d.footer.columns.map((c) => ({ ...c, links: c.links.map(follow) })) },
  }
}

/** Delete a page and every menu/footer link that pointed to it or its sections. */
function removePage(d: SiteDoc, id: string): SiteDoc {
  const gone = d.pages.find((p) => p.id === id)
  const sectionIds = new Set(gone?.sections.map((s) => s.id))
  const keep = (m: MenuItem) => !((m.link.kind === "page" && m.link.pageId === id) || (m.link.kind === "section" && sectionIds.has(m.link.sectionId)))
  return {
    ...d,
    pages: d.pages.filter((p) => p.id !== id),
    menu: d.menu.filter(keep).map((m) => ({ ...m, children: m.children?.filter(keep) })),
    footer: { ...d.footer, columns: d.footer.columns.map((c) => ({ ...c, links: c.links.filter(keep) })) },
  }
}

// ── Menu panel ─────────────────────────────────────────────────────────────
function MenuPanel({ doc, set }: { doc: SiteDoc; set: SetDoc }) {
  const [open, setOpen] = useState<string | null>(null)
  const setMenu = (fn: (m: MenuItem[]) => MenuItem[], key?: string) => set((d) => ({ ...d, menu: fn(d.menu) }), key)
  const editItem = (id: string, fn: (m: MenuItem) => MenuItem, key?: string) =>
    setMenu((list) => list.map((m) => (m.id === id ? fn(m) : { ...m, children: m.children?.map((c) => (c.id === id ? fn(c) : c)) })), key)
  const itemEditor = (m: MenuItem) => (
    <div className="bf-item-body">
      <TextInput label="Label" max={40} value={m.label} onChange={(label) => editItem(m.id, (x) => ({ ...x, label }), `ml:${m.id}`)} />
      <LinkPicker doc={doc} value={m.link} onChange={(link) => editItem(m.id, (x) => ({ ...x, link }))} />
    </div>
  )
  return (
    <>
      <div className="builder-panel-head">
        <h3>Menu</h3>
        <p>Links at the top of every page. Drag to reorder; add sub-items for a drop-down.</p>
      </div>
      <SortableList
        items={doc.menu}
        onMove={(a, b) => setMenu((l) => move(l, a, b))}
        render={(m, _i, h) => (
          <div className="bf-item open-able">
            <div className="bf-item-head">
              <Handle h={h} label={m.label} />
              <button type="button" className="bf-item-title" aria-expanded={open === m.id} onClick={() => setOpen(open === m.id ? null : m.id)}>
                {m.label || "Untitled"}
                {m.children?.length ? <small> · {m.children.length} sub-items</small> : null}
                <Icon name={open === m.id ? "ChevronUp" : "ChevronDown"} size={15} />
              </button>
              <button type="button" className="icon-btn" aria-label={`Remove ${m.label}`} onClick={() => setMenu((l) => l.filter((x) => x.id !== m.id))}>
                <Icon name="Trash2" size={14} />
              </button>
            </div>
            {open === m.id && (
              <>
                {itemEditor(m)}
                <div className="menu-children">
                  <span className="bf-label">Drop-down items</span>
                  <SortableList
                    items={m.children ?? []}
                    onMove={(a, b) => editItem(m.id, (x) => ({ ...x, children: move(x.children ?? [], a, b) }))}
                    render={(c, _j, hh) => (
                      <div className="bf-item">
                        <div className="bf-item-head">
                          <Handle h={hh} label={c.label} />
                          <button type="button" className="bf-item-title" onClick={() => setOpen(open === c.id ? m.id : c.id)}>
                            {c.label || "Untitled"}
                          </button>
                          <button type="button" className="icon-btn" aria-label={`Remove ${c.label}`} onClick={() => editItem(m.id, (x) => ({ ...x, children: (x.children ?? []).filter((y) => y.id !== c.id) }))}>
                            <Icon name="X" size={14} />
                          </button>
                        </div>
                        {itemEditor(c)}
                      </div>
                    )}
                  />
                  {(m.children?.length ?? 0) < 10 && (
                    <button type="button" className="bf-add" onClick={() => editItem(m.id, (x) => ({ ...x, children: [...(x.children ?? []), { id: newId("m"), label: "New link", link: { kind: "enquiry" } }] }))}>
                      <Icon name="Plus" size={15} /> Add a drop-down item
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        )}
      />
      {doc.menu.length < 12 && (
        <button
          type="button"
          className="bf-add big"
          onClick={() => {
            const id = newId("m")
            setMenu((l) => [...l, { id, label: "New link", link: { kind: "enquiry" } }])
            setOpen(id)
          }}
        >
          <Icon name="Plus" size={16} /> Add a menu link
        </button>
      )}
    </>
  )
}

// ── Theme panel ────────────────────────────────────────────────────────────
function ThemePanel({ doc, set, slug }: { doc: SiteDoc; set: SetDoc; slug: string }) {
  const t = doc.theme
  const setT = (patch: Partial<SiteDoc["theme"]>, key?: string) => set((d) => ({ ...d, theme: { ...d.theme, ...patch } }), key)
  return (
    <>
      <div className="builder-panel-head">
        <h3>Theme</h3>
        <p>Colours, fonts and logo for the whole website. Your student and teacher apps use the main colour too.</p>
      </div>
      <span className="bf-label">Colour presets</span>
      <div className="theme-presets">
        {PRESETS.map((p) => (
          <button
            key={p.name}
            type="button"
            className={t.primary === p.primary && t.secondary === p.secondary ? "active" : ""}
            onClick={() => setT({ primary: p.primary, secondary: p.secondary, accent: p.accent, background: p.background, buttonColor: undefined })}
          >
            <span className="theme-swatch">
              <i style={{ background: p.primary }} />
              <i style={{ background: p.secondary }} />
              <i style={{ background: p.accent }} />
            </span>
            {p.name}
          </button>
        ))}
      </div>
      <div className="bf-two">
        <ColorInput label="Main colour" value={t.primary} onChange={(primary) => setT({ primary }, "primary")} />
        <ColorInput label="Dark colour" value={t.secondary} onChange={(secondary) => setT({ secondary }, "secondary")} />
        <ColorInput label="Accent colour" value={t.accent} onChange={(accent) => setT({ accent }, "accent")} />
        <ColorInput label="Background" value={t.background} onChange={(background) => setT({ background }, "background")} />
        <ColorInput label="Button colour" value={t.buttonColor || t.primary} onChange={(buttonColor) => setT({ buttonColor }, "button")} />
        <ColorInput label="Button text" value={t.buttonText || "#ffffff"} onChange={(buttonText) => setT({ buttonText }, "buttonText")} />
      </div>
      <ContrastNote fg={t.buttonText || "#ffffff"} bg={t.buttonColor || t.primary} />
      <div className="bf-two">
        <Select label="Heading font" value={t.headingFont} options={FONTS.map((f) => [f, f] as const)} onChange={(headingFont) => setT({ headingFont })} />
        <Select label="Text font" value={t.bodyFont} options={FONTS.map((f) => [f, f] as const)} onChange={(bodyFont) => setT({ bodyFont })} />
      </div>
      <Select label="Corners" value={t.radius} options={[["sharp", "Sharp"], ["soft", "Soft"], ["round", "Round"]] as const} onChange={(radius) => setT({ radius })} />
      <fieldset className="bf-group">
        <legend>Brand</legend>
        <TextInput label="Name shown in the header" max={60} value={t.brandName} onChange={(brandName) => setT({ brandName }, "bn")} />
        <TextInput label="Small line under the name" max={40} value={t.brandTagline} placeholder="ACADEMY" onChange={(brandTagline) => setT({ brandTagline }, "bt")} />
        <ImageInput slug={slug} label="Logo" value={t.logoUrl} hint="A square PNG with a transparent background looks best." onChange={(logoUrl) => setT({ logoUrl })} />
        <ImageInput slug={slug} label="Browser tab icon (favicon)" value={t.faviconUrl} hint="Square, at least 64 × 64 px. Uses the logo if empty." onChange={(faviconUrl) => setT({ faviconUrl })} />
      </fieldset>
    </>
  )
}

/** WCAG contrast check for the button colours, in plain words. */
function ContrastNote({ fg, bg }: { fg: string; bg: string }) {
  const lum = (hex: string) => {
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
  }
  const ratio = useMemo(() => {
    const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x)
    return (a + 0.05) / (b + 0.05)
  }, [fg, bg])
  if (ratio >= 4.5) return null
  return <p className="bf-warn">Button text may be hard to read on this colour ({ratio.toFixed(1)}:1). Try white or a darker button.</p>
}

// ── Header & footer panel ──────────────────────────────────────────────────
function ChromePanel({ doc, set }: { doc: SiteDoc; set: SetDoc }) {
  const a = doc.announcement
  const hd = doc.header
  const f = doc.footer
  const setA = (patch: Partial<SiteDoc["announcement"]>, key?: string) => set((d) => ({ ...d, announcement: { ...d.announcement, ...patch } }), key)
  const setH = (patch: Partial<SiteDoc["header"]>, key?: string) => set((d) => ({ ...d, header: { ...d.header, ...patch } }), key)
  const setF = (patch: Partial<SiteDoc["footer"]>, key?: string) => set((d) => ({ ...d, footer: { ...d.footer, ...patch } }), key)
  return (
    <>
      <div className="builder-panel-head">
        <h3>Header & footer</h3>
        <p>Shown on every page.</p>
      </div>
      <fieldset className="bf-group">
        <legend>Top announcement bar</legend>
        <Toggle label="Show the bar" value={a.enabled} onChange={(enabled) => setA({ enabled })} />
        {a.enabled && (
          <>
            <TextInput label="Text" max={120} value={a.text} onChange={(text) => setA({ text }, "at")} />
            <ButtonInput label="Link on the right" doc={doc} value={a.button} onChange={(button) => setA({ button }, "ab")} />
          </>
        )}
      </fieldset>
      <fieldset className="bf-group">
        <legend>Header</legend>
        <Toggle label="Show “Student login”" value={hd.showLogin} onChange={(showLogin) => setH({ showLogin })} />
        {hd.showLogin && <TextInput label="Login link text" max={30} value={hd.loginLabel} onChange={(loginLabel) => setH({ loginLabel }, "hl")} />}
        <ButtonInput label="Header button" doc={doc} value={hd.cta} onChange={(cta) => setH({ cta }, "hc")} />
      </fieldset>
      <fieldset className="bf-group">
        <legend>Contact details</legend>
        <TextInput label="Address" multiline rows={2} max={200} value={f.address} onChange={(address) => setF({ address }, "fa")} />
        <TextInput label="Phone" max={30} value={f.phone} onChange={(phone) => setF({ phone }, "fp")} />
        <TextInput label="Email" max={120} value={f.email} onChange={(email) => setF({ email }, "fe")} />
      </fieldset>
      <fieldset className="bf-group">
        <legend>Footer</legend>
        <TextInput label="About text" multiline max={300} value={f.about} onChange={(about) => setF({ about }, "fab")} />
        <span className="bf-label">Link columns</span>
        <SortableList
          items={f.columns}
          onMove={(x, y) => setF({ columns: move(f.columns, x, y) })}
          render={(col, ci, h) => (
            <div className="bf-item open">
              <div className="bf-item-head">
                <Handle h={h} label={col.title} />
                <input className="bf-inline-input" aria-label="Column title" maxLength={40} value={col.title} onChange={(e) => setF({ columns: f.columns.map((c, j) => (j === ci ? { ...c, title: e.target.value } : c)) }, `fct:${col.id}`)} />
                <button type="button" className="icon-btn" aria-label={`Remove column ${col.title}`} onClick={() => setF({ columns: f.columns.filter((_, j) => j !== ci) })}>
                  <Icon name="Trash2" size={14} />
                </button>
              </div>
              <div className="bf-item-body">
                {col.links.map((l, li) => (
                  <div key={l.id} className="footer-link-edit">
                    <TextInput label={`Link ${li + 1}`} max={40} value={l.label} onChange={(label) => setF({ columns: f.columns.map((c, j) => (j === ci ? { ...c, links: c.links.map((x, k) => (k === li ? { ...x, label } : x)) } : c)) }, `fl:${l.id}`)} />
                    <LinkPicker doc={doc} value={l.link} onChange={(link) => setF({ columns: f.columns.map((c, j) => (j === ci ? { ...c, links: c.links.map((x, k) => (k === li ? { ...x, link } : x)) } : c)) })} />
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setF({ columns: f.columns.map((c, j) => (j === ci ? { ...c, links: c.links.filter((_, k) => k !== li) } : c)) })}>
                      Remove link
                    </button>
                  </div>
                ))}
                {col.links.length < 8 && (
                  <button type="button" className="bf-add" onClick={() => setF({ columns: f.columns.map((c, j) => (j === ci ? { ...c, links: [...c.links, { id: newId("m"), label: "New link", link: { kind: "enquiry" } }] } : c)) })}>
                    <Icon name="Plus" size={15} /> Add a link
                  </button>
                )}
              </div>
            </div>
          )}
        />
        {f.columns.length < 4 && (
          <button type="button" className="bf-add" onClick={() => setF({ columns: [...f.columns, { id: newId("c"), title: "Links", links: [] }] })}>
            <Icon name="Plus" size={15} /> Add a column
          </button>
        )}
        <span className="bf-label">Social links</span>
        {f.socials.map((so, si) => (
          <div key={so.id} className="bf-string-row">
            <select aria-label="Network" value={so.network} onChange={(e) => setF({ socials: f.socials.map((x, j) => (j === si ? { ...x, network: e.target.value as typeof so.network } : x)) })}>
              {(["facebook", "instagram", "youtube", "whatsapp", "linkedin", "x"] as const).map((n) => (
                <option key={n} value={n}>
                  {n === "x" ? "X" : n[0].toUpperCase() + n.slice(1)}
                </option>
              ))}
            </select>
            <input aria-label="Link" maxLength={500} placeholder="https://" value={so.url} onChange={(e) => setF({ socials: f.socials.map((x, j) => (j === si ? { ...x, url: e.target.value.trim() } : x)) }, `so:${so.id}`)} />
            <button type="button" className="icon-btn" aria-label="Remove" onClick={() => setF({ socials: f.socials.filter((_, j) => j !== si) })}>
              <Icon name="X" size={15} />
            </button>
          </div>
        ))}
        {f.socials.length < 6 && (
          <button type="button" className="bf-add" onClick={() => setF({ socials: [...f.socials, { id: newId("so"), network: "instagram", url: "https://" }] })}>
            <Icon name="Plus" size={15} /> Add a social link
          </button>
        )}
      </fieldset>
    </>
  )
}
