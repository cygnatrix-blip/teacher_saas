/**
 * Draws an institute website from its SiteDoc. Used by the live site and by the
 * editor's preview (mode "edit": clicks select sections instead of navigating).
 * Markup and classes follow the Classora institute design (site.css).
 */
import { useEffect, useState, type CSSProperties, type FormEvent, type MouseEvent, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { Link as RRLink } from "react-router"
import type { Course } from "../app/data"
import { ApiError, api, errorMessage } from "../app/api"
import { embedUrlAllowed, toEmbedUrl, type IconName, type MenuItem, type Section, type SectionPropsMap, type SiteDoc, type SiteLink, type SitePage } from "./types"
import { InstallAppButton } from "../app/pwa"
import "./site.css"
import "./site-extra.css"

// ── Icons (the design's line icons) ─────────────────────────────────────────
const PATHS: Record<IconName | "arrow" | "close" | "menu" | "chevron", ReactNode> = {
  arrow: (<><path d="M5 12h14" /><path d="m13 6 6 6-6 6" /></>),
  award: (<><circle cx="12" cy="8" r="5" /><path d="m8.5 12-2 9 5.5-3 5.5 3-2-9" /></>),
  book: (<><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" /><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z" /></>),
  check: <path d="m5 12 4 4L19 6" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  chevron: <path d="m6 9 6 6 6-6" />,
  play: <path d="m9 7 8 5-8 5V7Z" />,
  target: (<><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1" /></>),
  users: (<><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.9" /></>),
  star: <path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9L12 3Z" />,
  clock: (<><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>),
  globe: (<><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18" /></>),
  chart: <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />,
  calendar: (<><path d="M6 2v4M18 2v4M3 9h18" /><rect x="3" y="4" width="18" height="18" rx="3" /></>),
  message: <path d="M21 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4v8Z" />,
  spark: <path d="m12 3 1.5 4.5L18 9l-4.5 1.5L12 15l-1.5-4.5L6 9l4.5-1.5L12 3Z" />,
  shield: (<><path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Z" /><path d="m9 12 2 2 4-5" /></>),
}
export function Mark({ name, size = 19 }: { name: keyof typeof PATHS; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {PATHS[name] ?? PATHS.check}
    </svg>
  )
}

/** "Learn with *clarity*" → Learn with <em>clarity</em>; new lines → line breaks. Text only, never HTML. */
export function Rich({ text }: { text?: string }) {
  if (!text) return null
  return (
    <>
      {text.split("\n").map((line, i) => (
        <span key={i}>
          {i > 0 && <br />}
          {line.split(/(\*[^*]+\*)/g).map((part, j) => (part.startsWith("*") && part.endsWith("*") && part.length > 2 ? <em key={j}>{part.slice(1, -1)}</em> : part))}
        </span>
      ))}
    </>
  )
}

const initialsOf = (name?: string) =>
  (name ?? "")
    .split(/\s+/)
    .filter((w) => w && !/^(dr|mr|mrs|ms)\.?$/i.test(w))
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase() || "•"

// ── Theme → CSS variables ────────────────────────────────────────────────────
const RADIUS = { sharp: 0.25, soft: 1, round: 1.6 }
export function themeStyle(doc: SiteDoc): CSSProperties {
  const t = doc.theme
  return {
    "--site-primary": t.primary,
    "--site-secondary": t.secondary,
    "--site-accent": t.accent,
    "--site-bg": t.background,
    "--site-button": t.buttonColor || t.primary,
    "--site-button-text": t.buttonText || "#ffffff",
    "--site-heading-font": `"${t.headingFont}"`,
    "--site-body-font": `"${t.bodyFont}"`,
    "--site-r": RADIUS[t.radius] ?? 1,
  } as CSSProperties
}

/** Load the theme's Google fonts once per change. */
export function useSiteFonts(doc: SiteDoc | null) {
  const heading = doc?.theme.headingFont
  const body = doc?.theme.bodyFont
  useEffect(() => {
    if (!heading || !body) return
    const fam = (f: string) => `family=${f.replace(/ /g, "+")}:wght@400;500;600;700;800`
    const href = `https://fonts.googleapis.com/css2?${[...new Set([heading, body])].map(fam).join("&")}&display=swap`
    let link = document.getElementById("site-fonts") as HTMLLinkElement | null
    if (!link) {
      link = document.createElement("link")
      link.id = "site-fonts"
      link.rel = "stylesheet"
      document.head.appendChild(link)
    }
    if (link.href !== href) link.href = href
  }, [heading, body])
}

// ── Rendering context ────────────────────────────────────────────────────────
export interface SiteContext {
  /** URL prefix of this institute's pages: "/<slug>" on Classora, "" on its own domain. */
  base: string
  slug: string
  instituteName: string
  batches: Course[]
  /** "edit": clicks select sections and never navigate or send forms. */
  mode: "live" | "edit"
  selectedId?: string | null
  onSelect?: (sectionId: string) => void
}

type Ctx = SiteContext & { doc: SiteDoc; page: SitePage; openEnquiry: (interest?: string) => void }

function findPageOfSection(doc: SiteDoc, sectionId: string) {
  return doc.pages.find((p) => p.sections.some((s) => s.id === sectionId))
}
export const pagePath = (base: string, p: Pick<SitePage, "slug">) => (p.slug ? `${base}/${p.slug}` : base || "/")

/** Where a link goes. null = it opens the enquiry form (or goes nowhere). */
function resolve(link: SiteLink | undefined, c: Ctx): { to: string; external?: boolean; newTab?: boolean } | null {
  if (!link) return null
  switch (link.kind) {
    case "page": {
      const p = c.doc.pages.find((x) => x.id === link.pageId)
      return p ? { to: pagePath(c.base, p) } : null
    }
    case "section": {
      const p = findPageOfSection(c.doc, link.sectionId)
      if (!p) return null
      return p.id === c.page.id ? { to: `#${link.sectionId}` } : { to: `${pagePath(c.base, p)}#${link.sectionId}` }
    }
    case "batches": {
      const s = c.page.sections.find((x) => x.type === "batches" && !x.hidden)
      if (s) return { to: `#${s.id}` }
      const home = c.doc.pages.find((p) => p.slug === "")
      const hs = home?.sections.find((x) => x.type === "batches" && !x.hidden)
      return hs ? { to: `${pagePath(c.base, home!)}#${hs.id}` } : { to: `${c.base}/signup` }
    }
    case "url":
      return { to: link.href, external: !link.href.startsWith("/"), newTab: link.newTab }
    case "login":
      return { to: `${c.base}/login` }
    case "signup":
      return { to: `${c.base}/signup` }
    default:
      return null
  }
}

/** A link or button from the document. */
function Go({ link, c, className, children, ariaLabel, interest }: { link?: SiteLink; c: Ctx; className?: string; children: ReactNode; ariaLabel?: string; interest?: string }) {
  if (!link || link.kind === "none") return null
  const editing = c.mode === "edit"
  if (link.kind === "enquiry") {
    return (
      <button type="button" className={className} aria-label={ariaLabel} onClick={() => !editing && c.openEnquiry(interest)}>
        {children}
      </button>
    )
  }
  const r = resolve(link, c)
  if (!r) return null
  const stop = (e: MouseEvent) => editing && e.preventDefault()
  if (r.to.startsWith("#")) {
    return (
      <a className={className} aria-label={ariaLabel} href={r.to} onClick={(e) => {
        e.preventDefault()
        if (!editing) document.getElementById(r.to.slice(1))?.scrollIntoView({ behavior: "smooth", block: "start" })
      }}>
        {children}
      </a>
    )
  }
  if (r.external) {
    return (
      <a className={className} aria-label={ariaLabel} href={r.to} onClick={stop} {...(r.newTab ? { target: "_blank", rel: "noopener noreferrer" } : {})}>
        {children}
      </a>
    )
  }
  return (
    <RRLink className={className} aria-label={ariaLabel} to={r.to} onClick={stop}>
      {children}
    </RRLink>
  )
}

// ── Page chrome ─────────────────────────────────────────────────────────────
function Brand({ c, light }: { c: Ctx; light?: boolean }) {
  const t = c.doc.theme
  const name = t.brandName || c.instituteName
  return (
    <RRLink className={`academy-brand${light ? " light-brand" : ""}`} to={c.base || "/"} onClick={(e) => c.mode === "edit" && e.preventDefault()}>
      {t.logoUrl ? <img className="site-logo" src={t.logoUrl} alt="" /> : <i>{name.trim()[0]?.toUpperCase() ?? "•"}</i>}
      <span>
        <strong>{name}</strong>
        {t.brandTagline && <small>{t.brandTagline}</small>}
      </span>
    </RRLink>
  )
}

function NavItem({ item, c, close }: { item: MenuItem; c: Ctx; close: () => void }) {
  const [open, setOpen] = useState(false)
  if (!item.children?.length) {
    return (
      <span onClick={close} className="site-nav-item">
        <Go link={item.link} c={c}>{item.label}</Go>
      </span>
    )
  }
  return (
    <div className={`site-dropdown${open ? " open" : ""}`} onMouseLeave={() => setOpen(false)}>
      <button type="button" className="site-dropdown-toggle" aria-expanded={open} onClick={() => setOpen(!open)} onMouseEnter={() => setOpen(true)}>
        {item.label} <Mark name="chevron" size={14} />
      </button>
      <div className="site-dropdown-menu" role="menu">
        {item.link.kind !== "none" && (
          <span onClick={close}>
            <Go link={item.link} c={c}>{item.label}</Go>
          </span>
        )}
        {item.children.map((ch) => (
          <span key={ch.id} onClick={close}>
            <Go link={ch.link} c={c}>{ch.label}</Go>
          </span>
        ))}
      </div>
    </div>
  )
}

function Header({ c }: { c: Ctx }) {
  const [menuOpen, setMenuOpen] = useState(false)
  const { announcement: a, header: h, menu } = c.doc
  const close = () => setMenuOpen(false)
  return (
    <>
      {a.enabled && (a.text || a.button.label) && (
        <div className="academy-bar">
          <div className="academy-container">
            <span>{a.text}</span>
            {a.button.label && (
              <Go link={a.button.link} c={c}>
                {a.button.label} <Mark name="arrow" size={14} />
              </Go>
            )}
          </div>
        </div>
      )}
      <header className="academy-header">
        <nav className="academy-container academy-nav" aria-label="Main">
          <Brand c={c} />
          <div className={`academy-links ${menuOpen ? "open" : ""}`}>
            {menu.map((m) => (
              <NavItem key={m.id} item={m} c={c} close={close} />
            ))}
            <div className="academy-mobile-actions">
              {c.mode === "live" && <InstallAppButton className="site-install" />}
              {h.showLogin && <RRLink to={`${c.base}/login`} onClick={(e) => c.mode === "edit" && e.preventDefault()}>{h.loginLabel || "Student login"}</RRLink>}
              {h.cta.label && (
                <Go link={h.cta.link} c={c} className="academy-button small">
                  {h.cta.label}
                </Go>
              )}
            </div>
          </div>
          <div className="academy-nav-actions">
            {h.showLogin && <RRLink to={`${c.base}/login`} onClick={(e) => c.mode === "edit" && e.preventDefault()}>{h.loginLabel || "Student login"}</RRLink>}
            {h.cta.label && (
              <Go link={h.cta.link} c={c} className="academy-button small">
                {h.cta.label} <Mark name="arrow" size={14} />
              </Go>
            )}
          </div>
          <button type="button" className="academy-menu" onClick={() => setMenuOpen(!menuOpen)} aria-label={menuOpen ? "Close menu" : "Open menu"} aria-expanded={menuOpen}>
            <Mark name={menuOpen ? "close" : "menu"} />
          </button>
        </nav>
      </header>
    </>
  )
}

const SOCIAL_LABEL = { facebook: "Facebook", instagram: "Instagram", youtube: "YouTube", whatsapp: "WhatsApp", linkedin: "LinkedIn", x: "X" }

function Footer({ c }: { c: Ctx }) {
  const f = c.doc.footer
  const name = c.doc.theme.brandName || c.instituteName
  return (
    <footer className="academy-footer">
      <div className="academy-container academy-footer-grid">
        <div>
          <Brand c={c} light />
          {f.about && <p>{f.about}</p>}
          {f.socials.length > 0 && (
            <div className="site-socials">
              {f.socials.map((s) => (
                <a key={s.id} href={s.url} target="_blank" rel="noopener noreferrer" onClick={(e) => c.mode === "edit" && e.preventDefault()}>
                  {SOCIAL_LABEL[s.network]}
                </a>
              ))}
            </div>
          )}
        </div>
        {f.columns.map((col) => (
          <div key={col.id}>
            <strong>{col.title}</strong>
            {col.links.map((l) => (
              <Go key={l.id} link={l.link} c={c} className="site-footer-link">
                {l.label}
              </Go>
            ))}
          </div>
        ))}
        {(f.address || f.phone || f.email) && (
          <div>
            <strong>Visit us</strong>
            {f.address && <p className="site-pre">{f.address}</p>}
            {f.phone && <a href={`tel:${f.phone.replace(/[^\d+]/g, "")}`}>{f.phone}</a>}
            {f.email && <a href={`mailto:${f.email}`}>{f.email}</a>}
          </div>
        )}
      </div>
      <div className="academy-container academy-footer-bottom">
        <span>
          © {new Date().getFullYear()} {name}. All rights reserved.
        </span>
        <span className="site-footer-end">
          {c.mode === "live" && <InstallAppButton className="site-install footer" label={`Install the ${(c.doc.theme.brandName || c.instituteName).slice(0, 24)} app`} />}
          <span>
            Powered by <a href="https://classora.cygnatrix.com" target="_blank" rel="noopener noreferrer">Classora</a>
          </span>
        </span>
      </div>
    </footer>
  )
}

// ── Sections ────────────────────────────────────────────────────────────────
const head = (p: { kicker?: string; heading?: string }) => (
  <>
    {p.kicker && <span className="academy-kicker">{p.kicker}</span>}
    {p.heading && (
      <h2>
        <Rich text={p.heading} />
      </h2>
    )}
  </>
)

function Hero({ p, c }: { p: SectionPropsMap["hero"]; c: Ctx }) {
  return (
    <section className="academy-hero">
      <div className="academy-container academy-hero-grid">
        <div className="academy-hero-copy">
          {p.overline && (
            <span className="academy-overline">
              <Mark name="award" size={14} /> {p.overline}
            </span>
          )}
          <h1>
            <Rich text={p.headline} />
          </h1>
          {p.text && <p>{p.text}</p>}
          <div className="academy-hero-actions">
            {p.primary?.label && (
              <Go link={p.primary.link} c={c} className="academy-button large">
                {p.primary.label} <Mark name="arrow" />
              </Go>
            )}
            {p.secondary?.label && (
              <Go link={p.secondary.link} c={c} className="academy-video">
                <i>
                  <Mark name="play" size={15} />
                </i>{" "}
                {p.secondary.label}
              </Go>
            )}
          </div>
          {(p.stats?.length ?? 0) > 0 && (
            <div className="academy-stats">
              {p.stats!.map((s, i) => (
                <div key={i}>
                  <strong>{s.value}</strong>
                  <span>{s.label}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        {p.imageUrl && (
          <div className="academy-visual">
            <div className="academy-photo">
              <img src={p.imageUrl} alt="" loading="eager" decoding="async" />
            </div>
            {(p.badgeTitle || p.badgeText) && (
              <div className="academy-result">
                <i>
                  <Mark name="award" />
                </i>
                <span>
                  {p.badgeText && <small>{p.badgeText}</small>}
                  {p.badgeTitle && <strong>{p.badgeTitle}</strong>}
                </span>
              </div>
            )}
            {p.liveText && (
              <div className="academy-live">
                <i /> {p.liveText}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  )
}

function Proof({ p }: { p: SectionPropsMap["proof"] }) {
  return (
    <section className="academy-proof">
      <div className="academy-container">
        {p.title && <p>{p.title}</p>}
        <div>
          {(p.items ?? []).filter(Boolean).map((x, i) => (
            <span key={i}>{x}</span>
          ))}
        </div>
      </div>
    </section>
  )
}

function Programmes({ p, c }: { p: SectionPropsMap["programmes"]; c: Ctx }) {
  return (
    <section className="academy-section academy-programmes">
      <div className="academy-container">
        <div className="academy-section-head">
          <div>{head(p)}</div>
          {p.text && <p>{p.text}</p>}
        </div>
        <div className="academy-course-grid">
          {(p.items ?? []).map((it, i) => (
            <article className={`academy-course ${it.tone ?? "coral"}`} key={it.id ?? i}>
              <div className="academy-course-top">
                <i>
                  <Mark name={it.icon ?? "book"} size={23} />
                </i>
                {it.tag && <span>{it.tag}</span>}
              </div>
              <h3>{it.title}</h3>
              {it.text && <p>{it.text}</p>}
              <div className="academy-course-meta">
                {it.meta && (
                  <span>
                    <Mark name="users" size={14} /> {it.meta}
                  </span>
                )}
                {it.point && (
                  <span>
                    <Mark name="check" size={14} /> {it.point}
                  </span>
                )}
              </div>
              {it.button?.label && (
                <Go link={it.button.link} c={c} interest={it.title}>
                  {it.button.label} <Mark name="arrow" size={16} />
                </Go>
              )}
            </article>
          ))}
        </div>
      </div>
    </section>
  )
}

const TONE_CYCLE = ["coral", "teal", "blue"] as const

function Batches({ p, c }: { p: SectionPropsMap["batches"]; c: Ctx }) {
  const list = c.batches
  return (
    <section className="academy-section academy-batches">
      <div className="academy-container">
        <div className="academy-section-head">
          <div>{head(p)}</div>
          <div className="academy-batch-intro">
            {p.text && <p>{p.text}</p>}
            {p.note && (
              <span>
                <i />
                {p.note}
              </span>
            )}
          </div>
        </div>
        {list.length ? (
          <div className="academy-batch-grid">
            {list.map((b, i) => (
              <article className={`academy-batch-card ${TONE_CYCLE[i % 3]}`} key={b.id}>
                <div className="academy-batch-header">
                  <span>{b.seats === 0 ? "BATCH FULL" : "ENROLLING NOW"}</span>
                  <small>{b.board}</small>
                </div>
                <h3>{b.title}</h3>
                {b.description && <p className="site-batch-desc">{b.description}</p>}
                <div className="academy-batch-details">
                  <span>
                    <Mark name="clock" size={15} />
                    {b.schedule}
                  </span>
                  <span>
                    <Mark name="book" size={15} />
                    Fees {b.fee}
                  </span>
                </div>
                <div className="academy-batch-action">
                  <span>
                    <i />
                    {b.seats == null ? "Seats open" : b.seats === 0 ? "No seats left" : `${b.seats} seat${b.seats === 1 ? "" : "s"} left`}
                  </span>
                  <RRLink to={`${c.base}/courses/${b.id}`} onClick={(e) => c.mode === "edit" && e.preventDefault()}>
                    View batch <Mark name="arrow" size={16} />
                  </RRLink>
                </div>
              </article>
            ))}
          </div>
        ) : (
          <p className="site-empty">
            {c.mode === "edit" ? "Your public batches appear here automatically (Batches → make a batch public)." : "New batches will be announced soon."}
          </p>
        )}
        {(p.helpTitle || p.helpText) && (
          <div className="academy-batch-help">
            <span>
              <Mark name="users" size={18} />
            </span>
            <p>
              <strong>{p.helpTitle}</strong>
              {p.helpText}
            </p>
            <button type="button" onClick={() => c.mode === "live" && c.openEnquiry()}>
              {p.helpButton || "Help me choose"} <Mark name="arrow" size={16} />
            </button>
          </div>
        )}
      </div>
    </section>
  )
}

function Features({ p }: { p: SectionPropsMap["features"] }) {
  const card = p.card ?? {}
  return (
    <section className="academy-section academy-approach">
      <div className={`academy-container academy-approach-grid${p.visual === "none" ? " site-single" : ""}`}>
        {p.visual === "progress" && (
          <div className="academy-progress">
            <div className="academy-progress-top">
              <span>
                <small>Student progress</small>
                <strong>{card.name}</strong>
              </span>
              {card.label && <i>{card.label}</i>}
            </div>
            {card.score && (
              <div className="academy-score">
                <span>
                  <strong>{card.score}</strong>
                  <small>overall score</small>
                </span>
              </div>
            )}
            <div className="academy-subjects">
              {(card.rows ?? []).map((r, i) => (
                <div key={i}>
                  <p>
                    <span>{r.label}</span>
                    <strong>{r.value}</strong>
                  </p>
                  <i>
                    <b style={{ width: /^\d{1,3}%$/.test(r.value ?? "") ? r.value : "50%" }} />
                  </i>
                </div>
              ))}
            </div>
            {card.note && (
              <div className="academy-mentor">
                <i>{initialsOf(card.name)}</i>
                <p>
                  <strong>Mentor note</strong>
                  {card.note}
                </p>
              </div>
            )}
          </div>
        )}
        {p.visual === "image" && p.imageUrl && (
          <div className="site-feature-photo">
            <img src={p.imageUrl} alt="" loading="lazy" decoding="async" />
          </div>
        )}
        <div className="academy-approach-copy">
          {head(p)}
          {p.text && <p>{p.text}</p>}
          <div className="academy-methods">
            {(p.items ?? []).map((it, i) => (
              <div key={it.id ?? i}>
                <i>
                  <Mark name={it.icon ?? "check"} />
                </i>
                <span>
                  <strong>{it.title}</strong>
                  {it.text && <p>{it.text}</p>}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}

function Results({ p, c }: { p: SectionPropsMap["results"]; c: Ctx }) {
  return (
    <section className="academy-section academy-results">
      <div className="academy-container">
        <div className="academy-centered">
          {head(p)}
          {p.text && <p>{p.text}</p>}
        </div>
        {(p.people?.length ?? 0) > 0 && (
          <div className="academy-rankers">
            {p.people!.map((r, i) => (
              <article className={i === 0 ? "featured" : ""} key={r.id ?? i}>
                {i === 0 && <span className="academy-topper">TOP ACHIEVER</span>}
                {r.photoUrl ? <img className="site-person-photo" src={r.photoUrl} alt="" loading="lazy" /> : <i>{initialsOf(r.name)}</i>}
                <h3>{r.name}</h3>
                {r.exam && <p>{r.exam}</p>}
                {r.rank && <strong>{r.rank}</strong>}
                {r.score && <small>{r.score}</small>}
              </article>
            ))}
          </div>
        )}
        {(p.stats?.length ?? 0) > 0 && (
          <div className="academy-result-strip">
            {p.stripTitle && <span>{p.stripTitle}</span>}
            {p.stats!.map((s, i) => (
              <div key={i}>
                <strong>{s.value}</strong>
                <small>{s.label}</small>
              </div>
            ))}
            {p.button?.label && (
              <Go link={p.button.link} c={c}>
                {p.button.label} <Mark name="arrow" size={15} />
              </Go>
            )}
          </div>
        )}
      </div>
    </section>
  )
}

function Faculty({ p, c }: { p: SectionPropsMap["faculty"]; c: Ctx }) {
  return (
    <section className="academy-section academy-faculty">
      <div className="academy-container">
        <div className="academy-teacher-heading">
          <div className="academy-faculty-copy">
            {head(p)}
            {p.text && <p>{p.text}</p>}
          </div>
          {(p.points?.length ?? 0) > 0 && (
            <div>
              {p.points!.filter(Boolean).map((x, i) => (
                <span key={i}>
                  <i>
                    <Mark name="check" size={13} />
                  </i>
                  {x}
                </span>
              ))}
            </div>
          )}
        </div>
        <div className="academy-teacher-grid">
          {(p.people ?? []).map((t, i) => (
            <article key={t.id ?? i}>
              <div className="academy-teacher-profile">
                {t.photoUrl ? <img className={`site-teacher-photo tone-${i % 4}`} src={t.photoUrl} alt="" loading="lazy" /> : <i className={`tone-${i % 4}`}>{initialsOf(t.name)}</i>}
                <span>
                  {t.subject && <small>{t.subject}</small>}
                  <h3>{t.name}</h3>
                  {t.detail && <p>{t.detail}</p>}
                </span>
              </div>
              {t.text && <p>{t.text}</p>}
              {t.tag && (
                <div className="academy-teacher-footer">
                  <span>{t.tag}</span>
                </div>
              )}
            </article>
          ))}
        </div>
        {p.button?.label && (
          <Go link={p.button.link} c={c} className="academy-all-teachers">
            {p.button.label} <Mark name="arrow" size={16} />
          </Go>
        )}
      </div>
    </section>
  )
}

function Faq({ p }: { p: SectionPropsMap["faq"] }) {
  const [open, setOpen] = useState(0)
  return (
    <section className="academy-section academy-parent">
      <div className={`academy-container${p.quote ? "" : " site-single"}`}>
        {p.quote && (
          <div className="academy-quote">
            <span>“</span>
            <blockquote>{p.quote}</blockquote>
            <div>
              <i>{initialsOf(p.quoteName)}</i>
              <p>
                <strong>{p.quoteName}</strong>
                {p.quoteRole && <small>{p.quoteRole}</small>}
              </p>
            </div>
            {p.quoteNote && <small>{p.quoteNote}</small>}
          </div>
        )}
        <div className="academy-faq">
          {head(p)}
          {(p.items ?? []).map((it, i) => (
            <article className={open === i ? "open" : ""} key={it.id ?? i}>
              <button type="button" aria-expanded={open === i} onClick={() => setOpen(open === i ? -1 : i)}>
                {it.q}
                <i>›</i>
              </button>
              <div>
                <p>{it.a}</p>
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
  )
}

function Cta({ p, c }: { p: SectionPropsMap["cta"]; c: Ctx }) {
  return (
    <section className="academy-contact">
      <div className="academy-container">
        <div>
          {head(p)}
          {p.text && <p>{p.text}</p>}
        </div>
        {p.button?.label && (
          <Go link={p.button.link} c={c} className="academy-button light large">
            {p.button.label} <Mark name="arrow" />
          </Go>
        )}
      </div>
    </section>
  )
}

function RichText({ p }: { p: SectionPropsMap["richText"] }) {
  return (
    <section className={`academy-section site-richtext${p.align === "center" ? " center" : ""}`}>
      <div className="academy-container">
        {head(p)}
        {(p.body ?? "")
          .split(/\n{2,}/)
          .filter((x) => x.trim())
          .map((para, i) => (
            <p key={i} className="site-pre">
              {para}
            </p>
          ))}
      </div>
    </section>
  )
}

function ImageText({ p, c }: { p: SectionPropsMap["imageText"]; c: Ctx }) {
  return (
    <section className="academy-section site-imagetext">
      <div className={`academy-container site-imagetext-grid${p.imageSide === "left" ? " left" : ""}`}>
        <div>
          {head(p)}
          {p.text && <p className="site-pre">{p.text}</p>}
          {p.button?.label && (
            <Go link={p.button.link} c={c} className="academy-button">
              {p.button.label} <Mark name="arrow" size={16} />
            </Go>
          )}
        </div>
        {p.imageUrl ? (
          <div className="site-feature-photo">
            <img src={p.imageUrl} alt="" loading="lazy" decoding="async" />
          </div>
        ) : (
          <div className="site-feature-photo site-photo-empty">{c.mode === "edit" ? "Add a photo" : ""}</div>
        )}
      </div>
    </section>
  )
}

function Gallery({ p, c }: { p: SectionPropsMap["gallery"]; c: Ctx }) {
  const imgs = (p.images ?? []).filter((x) => x.url)
  if (!imgs.length && c.mode === "live") return null // nothing to show visitors yet
  return (
    <section className="academy-section site-gallery">
      <div className="academy-container">
        <div className="academy-centered">{head(p)}</div>
        {imgs.length ? (
          <div className="site-gallery-grid">
            {imgs.map((im, i) => (
              <figure key={im.id ?? i}>
                <img src={im.url} alt={im.caption ?? ""} loading="lazy" decoding="async" />
                {im.caption && <figcaption>{im.caption}</figcaption>}
              </figure>
            ))}
          </div>
        ) : (
          c.mode === "edit" && <p className="site-empty">Add photos in the panel on the right.</p>
        )}
      </div>
    </section>
  )
}

function Contact({ p, c }: { p: SectionPropsMap["contact"]; c: Ctx }) {
  const f = c.doc.footer
  return (
    <section className="academy-section site-contact">
      <div className="academy-container site-contact-grid">
        <div>
          {head(p)}
          {p.text && <p>{p.text}</p>}
          <ul className="site-contact-list">
            {f.address && (
              <li>
                <Mark name="globe" size={17} /> <span className="site-pre">{f.address}</span>
              </li>
            )}
            {f.phone && (
              <li>
                <Mark name="message" size={17} /> <a href={`tel:${f.phone.replace(/[^\d+]/g, "")}`}>{f.phone}</a>
              </li>
            )}
            {f.email && (
              <li>
                <Mark name="message" size={17} /> <a href={`mailto:${f.email}`}>{f.email}</a>
              </li>
            )}
          </ul>
          {p.mapUrl && (
            <a className="academy-button" href={p.mapUrl} target="_blank" rel="noopener noreferrer" onClick={(e) => c.mode === "edit" && e.preventDefault()}>
              Open in Maps <Mark name="arrow" size={16} />
            </a>
          )}
        </div>
        {p.showForm !== false && (
          <div className="site-contact-form">
            <EnquiryForm c={c} source="contact" />
          </div>
        )}
      </div>
    </section>
  )
}

/**
 * Own code runs with sandbox="allow-scripts …" and WITHOUT allow-same-origin: an opaque origin
 * that can't read Classora's storage or cookies, call its API as the visitor, or navigate the page.
 */
const CODE_SANDBOX = "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-pointer-lock allow-downloads allow-modals"
/** Embeds from known services keep their own origin (they need it to work). Still can't navigate the page. */
const URL_SANDBOX = "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-presentation"

function Embed({ p, c }: { p: SectionPropsMap["embed"]; c: Ctx }) {
  const height = Math.min(2000, Math.max(200, p.height ?? 640))
  const title = p.title || p.heading?.replace(/\*/g, "") || "Embedded content"
  let frame: ReactNode = null
  if (p.mode === "url") {
    if (p.url && embedUrlAllowed(p.url)) {
      frame = <iframe title={title} src={toEmbedUrl(p.url)} sandbox={URL_SANDBOX} allow="fullscreen; encrypted-media; picture-in-picture; clipboard-write" allowFullScreen loading="lazy" referrerPolicy="strict-origin-when-cross-origin" style={{ height }} />
    }
  } else if (p.code?.trim()) {
    frame = <iframe title={title} srcDoc={p.code} sandbox={CODE_SANDBOX} allow="fullscreen; clipboard-write; accelerometer; gyroscope" allowFullScreen loading="lazy" referrerPolicy="no-referrer" style={{ height }} />
  }
  if (!frame && c.mode === "live") return null
  return (
    <section className="academy-section site-embed">
      <div className={`academy-container site-embed-${p.width ?? "wide"}`}>
        {(p.kicker || p.heading || p.text) && (
          <div className="site-embed-head">
            {head(p)}
            {p.text && <p>{p.text}</p>}
          </div>
        )}
        {frame ? (
          <div className="site-embed-frame">
            {frame}
            {/* In the editor a click selects the section instead of going into the frame. */}
            {c.mode === "edit" && <span className="site-embed-shield" aria-hidden="true" />}
          </div>
        ) : (
          <p className="site-empty">
            {p.mode === "url" && p.url ? "This link can’t be embedded. Use one from the list in the panel, or paste embed code." : "Paste embed code or a link in the panel on the right."}
          </p>
        )}
      </div>
    </section>
  )
}

function SectionBody({ s, c }: { s: Section; c: Ctx }) {
  switch (s.type) {
    case "hero": return <Hero p={s.props} c={c} />
    case "proof": return <Proof p={s.props} />
    case "programmes": return <Programmes p={s.props} c={c} />
    case "batches": return <Batches p={s.props} c={c} />
    case "features": return <Features p={s.props} />
    case "results": return <Results p={s.props} c={c} />
    case "faculty": return <Faculty p={s.props} c={c} />
    case "faq": return <Faq p={s.props} />
    case "cta": return <Cta p={s.props} c={c} />
    case "richText": return <RichText p={s.props} />
    case "imageText": return <ImageText p={s.props} c={c} />
    case "gallery": return <Gallery p={s.props} c={c} />
    case "contact": return <Contact p={s.props} c={c} />
    case "embed": return <Embed p={s.props} c={c} />
    default: return null
  }
}

// ── Enquiry form (modal + inline) ───────────────────────────────────────────
const CLASSES = ["Class 1–5", "Class 6", "Class 7", "Class 8", "Class 9", "Class 10", "Class 11", "Class 12", "Dropper", "College", "Other"]

function interestOptions(c: Ctx) {
  const fromProgrammes = c.doc.pages.flatMap((pg) => pg.sections).flatMap((s) => (s.type === "programmes" ? (s.props.items ?? []).map((i) => i.title ?? "") : []))
  return [...new Set([...fromProgrammes, ...c.batches.map((b) => b.title)].filter(Boolean))].slice(0, 20)
}

function EnquiryForm({ c, source, interest: initial, onDone }: { c: Ctx; source: string; interest?: string; onDone?: () => void }) {
  const [f, setF] = useState({ name: "", phone: "", email: "", studentClass: "", interest: initial ?? "", message: "", website: "" })
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle")
  const [error, setError] = useState("")
  const options = interestOptions(c)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (c.mode === "edit") return setError("This is a preview: forms are sent from your live website.")
    setState("sending")
    setError("")
    try {
      await api("POST", `/t/${c.slug}/public/enquiries`, { ...f, source: source.slice(0, 120) })
      setState("sent")
    } catch (err) {
      setState("idle")
      setError(err instanceof ApiError ? err.message : errorMessage(err))
    }
  }
  if (state === "sent") {
    return (
      <div className="academy-success">
        <i>
          <Mark name="check" size={27} />
        </i>
        <h2>Thank you for reaching out.</h2>
        <p>{c.doc.theme.brandName || c.instituteName} will call you back soon.</p>
        {onDone && (
          <button type="button" className="academy-button" onClick={onDone}>
            Done
          </button>
        )}
      </div>
    )
  }
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }))
  return (
    <form onSubmit={submit} className="site-form">
      <label>
        Your name
        <input required minLength={2} maxLength={120} autoComplete="name" placeholder="Full name" value={f.name} onChange={set("name")} />
      </label>
      <div>
        <label>
          Mobile number
          <input required inputMode="tel" autoComplete="tel" pattern="\+?[0-9 \(\)\-]{8,20}" placeholder="+91 98765 43210" value={f.phone} onChange={set("phone")} />
        </label>
        <label>
          Current class
          <select value={f.studentClass} onChange={set("studentClass")}>
            <option value="">Select class</option>
            {CLASSES.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </label>
      </div>
      {options.length > 0 && (
        <label>
          Interested in
          <select value={f.interest} onChange={set("interest")}>
            <option value="">Not sure yet</option>
            {options.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </label>
      )}
      <label>
        Email (optional)
        <input type="email" autoComplete="email" maxLength={191} value={f.email} onChange={set("email")} />
      </label>
      {/* Honeypot: hidden from people, bots fill it. */}
      <input className="site-hp" type="text" name="company_website" tabIndex={-1} autoComplete="new-password" aria-hidden="true" hidden value={f.website} onChange={set("website")} />
      {error && (
        <p className="site-form-error" role="alert">
          {error}
        </p>
      )}
      <button className="academy-button large" type="submit" disabled={state === "sending"}>
        {state === "sending" ? "Sending…" : "Request a callback"} <Mark name="arrow" size={16} />
      </button>
      <small>By submitting, you agree to be contacted about our programmes.</small>
    </form>
  )
}

function EnquiryModal({ c, interest, onClose, style }: { c: Ctx; interest?: string; onClose: () => void; style: CSSProperties }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose()
    document.addEventListener("keydown", onKey)
    const prev = document.body.style.overflow
    document.body.style.overflow = "hidden"
    return () => {
      document.removeEventListener("keydown", onKey)
      document.body.style.overflow = prev
    }
  }, [onClose])
  return createPortal(
    <div className="academy academy-portal" style={style}>
      <div className="academy-modal-wrap" onMouseDown={onClose}>
        <div className="academy-modal" role="dialog" aria-modal="true" aria-labelledby="enquiry-title" onMouseDown={(e) => e.stopPropagation()}>
          <button type="button" className="academy-modal-close" onClick={onClose} aria-label="Close">
            <Mark name="close" />
          </button>
          <span className="academy-kicker">Start with a conversation</span>
          <h2 id="enquiry-title">Book a free counselling session</h2>
          <p>Tell us a little about the student and we’ll help you choose the right programme.</p>
          <EnquiryForm c={c} source={c.page.slug || "home"} interest={interest} onDone={onClose} />
        </div>
      </div>
    </div>,
    document.body,
  )
}

// ── The whole site ──────────────────────────────────────────────────────────
export function SiteView({ doc, page, ctx, children }: { doc: SiteDoc; page: SitePage; ctx: SiteContext; children?: ReactNode }) {
  const [enquiry, setEnquiry] = useState<{ interest?: string } | null>(null)
  const c: Ctx = { ...ctx, doc, page, openEnquiry: (interest) => setEnquiry({ interest }) }
  const style = themeStyle(doc)
  useSiteFonts(doc)

  // Live site: jump to #section after navigating from another page.
  useEffect(() => {
    if (ctx.mode !== "live" || !window.location.hash) return
    const el = document.getElementById(decodeURIComponent(window.location.hash.slice(1)))
    if (el) setTimeout(() => el.scrollIntoView({ block: "start" }), 50)
  }, [ctx.mode, page.id])

  const sections = page.sections.filter((s) => ctx.mode === "edit" || !s.hidden)
  return (
    <div className="academy" style={style}>
      <Header c={c} />
      <main>
        {children}
        {!children && page.slug !== "" && !sections.some((s) => s.type === "hero") && (
          <div className="site-page-title">
            <div className="academy-container">
              <h1>{page.title}</h1>
            </div>
          </div>
        )}
        {sections.map((s) =>
          ctx.mode === "edit" ? (
            <div
              key={s.id}
              id={s.id}
              className={`site-edit-section${ctx.selectedId === s.id ? " selected" : ""}${s.hidden ? " is-hidden" : ""}`}
              onClickCapture={(e) => {
                const a = (e.target as HTMLElement).closest("a")
                if (a) e.preventDefault()
                ctx.onSelect?.(s.id)
              }}
            >
              <span className="site-edit-chip">{s.hidden ? "Hidden · " : ""}{SECTION_LABELS[s.type]}</span>
              <SectionBody s={s} c={c} />
            </div>
          ) : (
            <div key={s.id} id={s.id} className="site-anchor">
              <SectionBody s={s} c={c} />
            </div>
          ),
        )}
        {!children && sections.length === 0 && <p className="site-empty site-empty-page">{ctx.mode === "edit" ? "This page is empty. Add a section from the panel on the left." : ""}</p>}
      </main>
      <Footer c={c} />
      {enquiry && <EnquiryModal c={c} interest={enquiry.interest} onClose={() => setEnquiry(null)} style={style} />}
    </div>
  )
}

export const SECTION_LABELS: Record<Section["type"], string> = {
  hero: "Hero banner",
  proof: "Exams strip",
  programmes: "Programmes",
  batches: "Upcoming batches",
  features: "Why choose us",
  results: "Results",
  faculty: "Teachers",
  faq: "Testimonial & FAQ",
  cta: "Call to action",
  richText: "Text",
  imageText: "Image + text",
  gallery: "Gallery",
  contact: "Contact",
  embed: "Embed",
}
