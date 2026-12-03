/**
 * An institute's website, as built in the drag-and-drop editor (Admin → Website).
 *
 *   theme        colours, fonts, corner style, logo, favicon
 *   announcement thin bar above the header
 *   menu         header links, one level of sub-menus
 *   footer       about text, link columns, contact details
 *   pages[]      home ("" slug) + custom pages; each page is an ordered list of sections
 *
 * Stored as JSON: tenants.site_draft_json (being edited) and tenants.site_json (published).
 * Everything is plain text: the website renders it as text, never as HTML, so an owner
 * can't inject scripts. Links and image URLs are checked here; colours are #rrggbb.
 */
import { z } from 'zod';

export const SITE_DOC_VERSION = 2;
export const SITE_DOC_MAX_BYTES = 1_500_000;
/** Pasted embed code (a simulation, a widget). It runs in a sandboxed frame, see EMBED below. */
export const EMBED_CODE_MAX = 200_000;

/**
 * Embeds. Two kinds, both safe for a site that shares its address with the portals:
 *  - url:  only from services built to be embedded (list below), shown in an iframe;
 *  - code: the institute's own HTML/JS, shown with <iframe sandbox="allow-scripts …" srcdoc>
 *          and NO allow-same-origin: it runs in an opaque origin, so it can't read Classora's
 *          storage, cookies or pages, and can't navigate the site.
 */
export const EMBED_HOSTS = [
  'www.youtube.com', 'youtube.com', 'youtu.be', 'www.youtube-nocookie.com', 'player.vimeo.com', 'vimeo.com',
  'www.google.com', 'maps.google.com', 'docs.google.com', 'drive.google.com', 'calendar.google.com',
  'phet.colorado.edu', 'www.geogebra.org', 'geogebra.org', 'www.desmos.com', 'h5p.org', 'h5p.com',
  'scratch.mit.edu', 'codepen.io', 'www.canva.com', 'padlet.com', 'www.loom.com', 'app.wizer.me', 'wordwall.net', 'quizizz.com',
];
export function embedUrlAllowed(u: string) {
  try {
    const url = new URL(u);
    if (url.protocol !== 'https:') return false;
    const host = url.hostname.toLowerCase();
    if (host === 'www.google.com' || host === 'maps.google.com') return url.pathname.startsWith('/maps/embed');
    return EMBED_HOSTS.includes(host) || host.endsWith('.h5p.com');
  } catch {
    return false;
  }
}

export const FONTS = ['Manrope', 'DM Sans', 'Inter', 'Poppins', 'Nunito', 'Mukta', 'Lora', 'Merriweather', 'Playfair Display'] as const;
export const ICONS = ['award', 'book', 'check', 'play', 'target', 'users', 'star', 'clock', 'globe', 'chart', 'calendar', 'message', 'spark', 'shield'] as const;
export const TONES = ['coral', 'teal', 'blue', 'violet', 'amber'] as const;
/** Page addresses that belong to the app itself. */
export const RESERVED_SLUGS = ['login', 'signup', 'join', 'app', 'admin', 'courses', 'platform', 'api', 'assets', 'teacher-signup', 'p'];

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,40}$/);
const text = (max: number) => z.string().max(max);
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Colours are #rrggbb');
/** https:// images, files uploaded to Classora (/api/v1/…/files/<id>/public), or built-in stock images (/images/…). */
export const imageUrl = z
  .string()
  .max(500)
  .refine((v) => v === '' || /^https:\/\/[^\s"'<>]+$/.test(v) || /^\/api\/v1\/(t\/[a-z0-9-]+\/)?files\/[0-9a-f-]{36}\/public$/.test(v) || /^\/images\/[a-z0-9-]+\.(webp|jpg|png|svg)$/.test(v), 'Upload the image, or use an https:// link');
const href = z
  .string()
  .max(500)
  .refine((v) => /^(https?:\/\/[^\s"'<>]+|mailto:[^\s"'<>]+|tel:\+?[0-9 ()-]{3,20}|\/[a-zA-Z0-9/_.#?=&-]*)$/.test(v), 'Links start with https://, mailto:, tel: or /');

export const linkSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }),
  z.object({ kind: z.literal('page'), pageId: id }),
  z.object({ kind: z.literal('section'), sectionId: id }),
  z.object({ kind: z.literal('url'), href, newTab: z.boolean().optional() }),
  z.object({ kind: z.literal('enquiry') }),
  z.object({ kind: z.literal('login') }),
  z.object({ kind: z.literal('signup') }),
  z.object({ kind: z.literal('batches') }),
]);
const button = z.object({ label: text(60), link: linkSchema }).partial();
const stat = z.object({ value: text(30), label: text(60) }).partial();
const icon = z.enum(ICONS);
const tone = z.enum(TONES);

const sectionProps = {
  hero: z.object({
    overline: text(80), headline: text(160), text: text(500),
    primary: button, secondary: button, stats: z.array(stat).max(4),
    imageUrl, badgeTitle: text(60), badgeText: text(80), liveText: text(60),
  }).partial(),
  proof: z.object({ title: text(80), items: z.array(text(40)).max(12) }).partial(),
  programmes: z.object({
    kicker: text(80), heading: text(160), text: text(400),
    items: z.array(z.object({ id, tag: text(30), title: text(80), text: text(300), meta: text(80), point: text(80), icon, tone, button }).partial()).max(12),
  }).partial(),
  batches: z.object({ kicker: text(80), heading: text(160), text: text(400), note: text(80), helpTitle: text(80), helpText: text(200), helpButton: text(40) }).partial(),
  features: z.object({
    kicker: text(80), heading: text(160), text: text(500),
    items: z.array(z.object({ id, icon, title: text(80), text: text(300) }).partial()).max(8),
    visual: z.enum(['progress', 'image', 'none']), imageUrl,
    card: z.object({ name: text(60), label: text(60), score: text(10), rows: z.array(stat).max(5), note: text(160) }).partial(),
  }).partial(),
  results: z.object({
    kicker: text(80), heading: text(160), text: text(400),
    people: z.array(z.object({ id, name: text(60), exam: text(60), rank: text(40), score: text(40), photoUrl: imageUrl }).partial()).max(12),
    stripTitle: text(60), stats: z.array(stat).max(4), button,
  }).partial(),
  faculty: z.object({
    kicker: text(80), heading: text(160), text: text(500), points: z.array(text(80)).max(5),
    people: z.array(z.object({ id, name: text(60), subject: text(60), detail: text(80), tag: text(40), text: text(240), photoUrl: imageUrl }).partial()).max(16),
    button,
  }).partial(),
  faq: z.object({
    quote: text(500), quoteName: text(60), quoteRole: text(80), quoteNote: text(80),
    kicker: text(80), heading: text(160),
    items: z.array(z.object({ id, q: text(200), a: text(1000) }).partial()).max(20),
  }).partial(),
  cta: z.object({ kicker: text(80), heading: text(200), text: text(400), button }).partial(),
  richText: z.object({ kicker: text(80), heading: text(160), body: text(8000), align: z.enum(['left', 'center']) }).partial(),
  imageText: z.object({ kicker: text(80), heading: text(160), text: text(2000), imageUrl, imageSide: z.enum(['left', 'right']), button }).partial(),
  gallery: z.object({ kicker: text(80), heading: text(160), images: z.array(z.object({ id, url: imageUrl, caption: text(120) }).partial()).max(24) }).partial(),
  contact: z.object({ kicker: text(80), heading: text(160), text: text(400), showForm: z.boolean(), mapUrl: z.union([href, z.literal('')]) }).partial(),
  embed: z.object({
    kicker: text(80), heading: text(160), text: text(500),
    mode: z.enum(['url', 'code']),
    url: z.string().max(1000).refine((v) => v === '' || embedUrlAllowed(v), 'This site can’t be embedded. Use YouTube, Google Maps/Forms/Slides/Docs, PhET, GeoGebra, Desmos, H5P… or paste embed code'),
    code: z.string().max(EMBED_CODE_MAX, 'Embed code is too long (200,000 characters at most)'),
    height: z.number().int().min(200).max(2000),
    width: z.enum(['normal', 'wide', 'full']),
    title: text(120),
  }).partial(),
} as const;
export type SectionType = keyof typeof sectionProps;
export const SECTION_TYPES = Object.keys(sectionProps) as SectionType[];

const sectionSchema = z.discriminatedUnion(
  'type',
  SECTION_TYPES.map((t) => z.object({ id, type: z.literal(t), hidden: z.boolean().optional(), props: sectionProps[t] })) as unknown as [
    z.ZodDiscriminatedUnionOption<'type'>,
    ...z.ZodDiscriminatedUnionOption<'type'>[],
  ],
);

const menuItem = z.object({ id, label: text(40), link: linkSchema });
const pageSchema = z.object({
  id,
  title: text(80).min(1),
  slug: z.string().regex(/^([a-z0-9-]{1,60})?$/, 'Page addresses use a–z, 0–9 and -'),
  description: text(300).optional(),
  sections: z.array(sectionSchema).max(40),
});

export const siteDocSchema = z
  .object({
    version: z.literal(SITE_DOC_VERSION),
    theme: z.object({
      primary: color, secondary: color, accent: color, background: color,
      buttonColor: color.optional(), buttonText: color.optional(),
      headingFont: z.enum(FONTS), bodyFont: z.enum(FONTS),
      radius: z.enum(['sharp', 'soft', 'round']),
      logoUrl: imageUrl.optional(), faviconUrl: imageUrl.optional(),
      brandName: text(60).optional(), brandTagline: text(40).optional(),
    }),
    announcement: z.object({ enabled: z.boolean(), text: text(120), button }),
    header: z.object({ showLogin: z.boolean(), loginLabel: text(30), cta: button }),
    menu: z.array(menuItem.extend({ children: z.array(menuItem).max(10).optional() })).max(12),
    footer: z.object({
      about: text(300),
      columns: z.array(z.object({ id, title: text(40), links: z.array(menuItem).max(8) })).max(4),
      address: text(200), phone: text(30), email: text(120),
      socials: z.array(z.object({ id, network: z.enum(['facebook', 'instagram', 'youtube', 'whatsapp', 'linkedin', 'x']), url: href })).max(6),
    }),
    pages: z.array(pageSchema).min(1).max(20),
  })
  .superRefine((doc, ctx) => {
    const homes = doc.pages.filter((p) => p.slug === '');
    if (homes.length !== 1) ctx.addIssue({ code: 'custom', path: ['pages'], message: 'The site needs exactly one home page' });
    const slugs = new Set<string>();
    const ids = new Set<string>();
    doc.pages.forEach((p, i) => {
      if (p.slug && RESERVED_SLUGS.includes(p.slug)) ctx.addIssue({ code: 'custom', path: ['pages', i, 'slug'], message: `“${p.slug}” is used by Classora; pick another page address` });
      if (slugs.has(p.slug)) ctx.addIssue({ code: 'custom', path: ['pages', i, 'slug'], message: `Two pages use the address “${p.slug || 'home'}”` });
      slugs.add(p.slug);
      for (const s of p.sections) {
        if (ids.has(s.id)) ctx.addIssue({ code: 'custom', path: ['pages', i], message: 'Duplicate section id' });
        ids.add(s.id);
      }
    });
    if (JSON.stringify(doc).length > SITE_DOC_MAX_BYTES) ctx.addIssue({ code: 'custom', message: 'The website is too large; remove some sections or images' });
  });

export type SiteDoc = z.infer<typeof siteDocSchema>;

/** A stored site_json that is a builder document (older sites stored free-form content). */
export const isSiteDoc = (v: unknown): v is SiteDoc => Boolean(v && typeof v === 'object' && (v as { version?: unknown }).version === SITE_DOC_VERSION);
