/**
 * The institute website document (same shape the server validates in
 * backend/src/lib/site-doc.ts). Everything is plain text: rendered as text, never HTML.
 */
export const SITE_DOC_VERSION = 2 as const

export const FONTS = ["Manrope", "DM Sans", "Inter", "Poppins", "Nunito", "Mukta", "Lora", "Merriweather", "Playfair Display"] as const
export const ICONS = ["award", "book", "check", "play", "target", "users", "star", "clock", "globe", "chart", "calendar", "message", "spark", "shield"] as const
export const TONES = ["coral", "teal", "blue", "violet", "amber"] as const
export const RESERVED_SLUGS = ["login", "signup", "join", "app", "admin", "courses", "platform", "api", "assets", "teacher-signup", "p"]

export type Font = (typeof FONTS)[number]
export type IconName = (typeof ICONS)[number]
export type Tone = (typeof TONES)[number]

export type SiteLink =
  | { kind: "none" }
  | { kind: "page"; pageId: string }
  | { kind: "section"; sectionId: string }
  | { kind: "url"; href: string; newTab?: boolean }
  | { kind: "enquiry" }
  | { kind: "login" }
  | { kind: "signup" }
  | { kind: "batches" }

export type Btn = { label?: string; link?: SiteLink }
export type Stat = { value?: string; label?: string }

export interface SectionPropsMap {
  hero: {
    overline?: string; headline?: string; text?: string; primary?: Btn; secondary?: Btn; stats?: Stat[]
    imageUrl?: string; badgeTitle?: string; badgeText?: string; liveText?: string
  }
  proof: { title?: string; items?: string[] }
  programmes: {
    kicker?: string; heading?: string; text?: string
    items?: { id?: string; tag?: string; title?: string; text?: string; meta?: string; point?: string; icon?: IconName; tone?: Tone; button?: Btn }[]
  }
  batches: { kicker?: string; heading?: string; text?: string; note?: string; helpTitle?: string; helpText?: string; helpButton?: string }
  features: {
    kicker?: string; heading?: string; text?: string
    items?: { id?: string; icon?: IconName; title?: string; text?: string }[]
    visual?: "progress" | "image" | "none"; imageUrl?: string
    card?: { name?: string; label?: string; score?: string; rows?: Stat[]; note?: string }
  }
  results: {
    kicker?: string; heading?: string; text?: string
    people?: { id?: string; name?: string; exam?: string; rank?: string; score?: string; photoUrl?: string }[]
    stripTitle?: string; stats?: Stat[]; button?: Btn
  }
  faculty: {
    kicker?: string; heading?: string; text?: string; points?: string[]
    people?: { id?: string; name?: string; subject?: string; detail?: string; tag?: string; text?: string; photoUrl?: string }[]
    button?: Btn
  }
  faq: {
    quote?: string; quoteName?: string; quoteRole?: string; quoteNote?: string
    kicker?: string; heading?: string; items?: { id?: string; q?: string; a?: string }[]
  }
  cta: { kicker?: string; heading?: string; text?: string; button?: Btn }
  richText: { kicker?: string; heading?: string; body?: string; align?: "left" | "center" }
  imageText: { kicker?: string; heading?: string; text?: string; imageUrl?: string; imageSide?: "left" | "right"; button?: Btn }
  gallery: { kicker?: string; heading?: string; images?: { id?: string; url?: string; caption?: string }[] }
  contact: { kicker?: string; heading?: string; text?: string; showForm?: boolean; mapUrl?: string }
  embed: {
    kicker?: string; heading?: string; text?: string
    mode?: "url" | "code"; url?: string; code?: string
    height?: number; width?: "normal" | "wide" | "full"; title?: string
  }
}
export type SectionType = keyof SectionPropsMap
export type Section<T extends SectionType = SectionType> = { [K in T]: { id: string; type: K; hidden?: boolean; props: SectionPropsMap[K] } }[T]

export type MenuItem = { id: string; label: string; link: SiteLink; children?: MenuItem[] }
export type SitePage = { id: string; title: string; slug: string; description?: string; sections: Section[] }

export interface SiteTheme {
  primary: string
  secondary: string
  accent: string
  background: string
  buttonColor?: string
  buttonText?: string
  headingFont: Font
  bodyFont: Font
  radius: "sharp" | "soft" | "round"
  logoUrl?: string
  faviconUrl?: string
  brandName?: string
  brandTagline?: string
}

export interface SiteDoc {
  version: typeof SITE_DOC_VERSION
  theme: SiteTheme
  announcement: { enabled: boolean; text: string; button: Btn }
  header: { showLogin: boolean; loginLabel: string; cta: Btn }
  menu: MenuItem[]
  footer: {
    about: string
    columns: { id: string; title: string; links: MenuItem[] }[]
    address: string
    phone: string
    email: string
    socials: { id: string; network: "facebook" | "instagram" | "youtube" | "whatsapp" | "linkedin" | "x"; url: string }[]
  }
  pages: SitePage[]
}

/** Services that are built to be embedded (same list as the server's EMBED_HOSTS). */
export const EMBED_HOSTS = [
  "www.youtube.com", "youtube.com", "youtu.be", "www.youtube-nocookie.com", "player.vimeo.com", "vimeo.com",
  "www.google.com", "maps.google.com", "docs.google.com", "drive.google.com", "calendar.google.com",
  "phet.colorado.edu", "www.geogebra.org", "geogebra.org", "www.desmos.com", "h5p.org", "h5p.com",
  "scratch.mit.edu", "codepen.io", "www.canva.com", "padlet.com", "www.loom.com", "app.wizer.me", "wordwall.net", "quizizz.com",
]
export function embedUrlAllowed(u: string) {
  try {
    const url = new URL(u)
    if (url.protocol !== "https:") return false
    const host = url.hostname.toLowerCase()
    if (host === "www.google.com" || host === "maps.google.com") return url.pathname.startsWith("/maps/embed")
    return EMBED_HOSTS.includes(host) || host.endsWith(".h5p.com")
  } catch {
    return false
  }
}
/** Share links → player links (YouTube watch / youtu.be, vimeo.com/123). Others unchanged. */
export function toEmbedUrl(u: string) {
  try {
    const url = new URL(u)
    const host = url.hostname.replace(/^www\./, "")
    const yt = host === "youtu.be" ? url.pathname.slice(1) : host === "youtube.com" && url.pathname === "/watch" ? url.searchParams.get("v") : null
    if (yt && /^[\w-]{6,20}$/.test(yt)) return `https://www.youtube-nocookie.com/embed/${yt}`
    const vm = host === "vimeo.com" ? url.pathname.match(/^\/(\d+)/)?.[1] : null
    if (vm) return `https://player.vimeo.com/video/${vm}`
    return u
  } catch {
    return u
  }
}

export const isSiteDoc = (v: unknown): v is SiteDoc => Boolean(v && typeof v === "object" && (v as { version?: unknown }).version === SITE_DOC_VERSION)
