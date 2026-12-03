/**
 * What the editor's right-hand panel shows for each section type.
 */
import type { FieldSpec } from "./fields"
import { newId } from "./defaults"
import type { SectionType } from "./types"

const HL = "Put *stars* around words to colour them. Press Enter for a new line."
const kicker: FieldSpec = { kind: "text", k: "kicker", label: "Small heading above", max: 80 }
const heading: FieldSpec = { kind: "textarea", k: "heading", label: "Heading", max: 160, rows: 2, hint: HL }
const text = (max = 400, label = "Text"): FieldSpec => ({ kind: "textarea", k: "text", label, max, rows: 3 })
const stats = (max: number): FieldSpec => ({
  kind: "list", k: "stats", label: "Numbers", max, addLabel: "Add a number",
  title: (s) => [s.value, s.label].filter(Boolean).join(" "),
  fields: [{ kind: "text", k: "value", label: "Number", max: 30, placeholder: "4,200+" }, { kind: "text", k: "label", label: "Label", max: 60, placeholder: "students mentored" }],
  make: () => ({ value: "", label: "" }),
})

export const SECTION_FIELDS: Record<SectionType, FieldSpec[]> = {
  hero: [
    { kind: "text", k: "overline", label: "Small badge", max: 80, placeholder: "Trusted learning since 2012" },
    { kind: "textarea", k: "headline", label: "Headline", max: 160, rows: 2, hint: HL },
    text(500, "Intro text"),
    { kind: "button", k: "primary", label: "Main button" },
    { kind: "button", k: "secondary", label: "Second button" },
    stats(4),
    { kind: "image", k: "imageUrl", label: "Photo", hint: "A wide photo works best (at least 1200 px wide)." },
    { kind: "text", k: "badgeText", label: "Photo card: small text", max: 80, placeholder: "Our 2024 result" },
    { kind: "text", k: "badgeTitle", label: "Photo card: big text", max: 60, placeholder: "38 students above 95%" },
    { kind: "text", k: "liveText", label: "Green “live” label", max: 60, placeholder: "Leave empty to hide" },
  ],
  proof: [
    { kind: "text", k: "title", label: "Title", max: 80 },
    { kind: "strings", k: "items", label: "Labels", max: 12, itemMax: 40, addLabel: "Add a label" },
  ],
  programmes: [
    kicker, heading, text(),
    {
      kind: "list", k: "items", label: "Programmes", max: 12, addLabel: "Add a programme",
      title: (i) => String(i.title ?? ""),
      fields: [
        { kind: "text", k: "tag", label: "Tag", max: 30, placeholder: "ENGINEERING" },
        { kind: "text", k: "title", label: "Name", max: 80 },
        { kind: "textarea", k: "text", label: "Description", max: 300 },
        { kind: "text", k: "meta", label: "Who it’s for", max: 80, placeholder: "Classes 11–12" },
        { kind: "text", k: "point", label: "Highlight", max: 80, placeholder: "Weekly tests & reports" },
        { kind: "icon", k: "icon" },
        { kind: "tone", k: "tone" },
        { kind: "button", k: "button", label: "Button" },
      ],
      make: () => ({ tag: "", title: "New programme", text: "", meta: "", point: "", icon: "book", tone: "coral", button: { label: "View programme", link: { kind: "enquiry" } } }),
    },
  ],
  batches: [
    { kind: "note", text: "Your public batches show here automatically, with seats left. Manage them under Batches." },
    kicker, heading, text(),
    { kind: "text", k: "note", label: "Green note", max: 80, placeholder: "New admissions currently open" },
    { kind: "text", k: "helpTitle", label: "Help box: title", max: 80 },
    { kind: "text", k: "helpText", label: "Help box: text", max: 200 },
    { kind: "text", k: "helpButton", label: "Help box: button", max: 40 },
  ],
  features: [
    kicker, heading, text(500),
    {
      kind: "list", k: "items", label: "Points", max: 8, addLabel: "Add a point",
      title: (i) => String(i.title ?? ""),
      fields: [{ kind: "icon", k: "icon" }, { kind: "text", k: "title", label: "Title", max: 80 }, { kind: "textarea", k: "text", label: "Text", max: 300 }],
      make: () => ({ icon: "check", title: "New point", text: "" }),
    },
    { kind: "select", k: "visual", label: "Beside the text", options: [["progress", "A sample progress card"], ["image", "A photo"], ["none", "Nothing"]] },
    { kind: "image", k: "imageUrl", label: "Photo (when “A photo” is chosen)" },
    {
      kind: "group", k: "card", label: "Progress card",
      fields: [
        { kind: "text", k: "name", label: "Student name", max: 60 },
        { kind: "text", k: "label", label: "Label", max: 60, placeholder: "Class 12 · JEE" },
        { kind: "text", k: "score", label: "Overall score", max: 10, placeholder: "87%" },
        {
          kind: "list", k: "rows", label: "Subjects", max: 5, addLabel: "Add a subject",
          title: (r) => [r.label, r.value].filter(Boolean).join(" · "),
          fields: [{ kind: "text", k: "label", label: "Subject", max: 60 }, { kind: "text", k: "value", label: "Score (like 88%)", max: 30 }],
          make: () => ({ label: "Subject", value: "80%" }),
        },
        { kind: "textarea", k: "note", label: "Mentor note", max: 160 },
      ],
    },
  ],
  results: [
    kicker, heading, text(),
    {
      kind: "list", k: "people", label: "Toppers", max: 12, addLabel: "Add a student",
      title: (p) => String(p.name ?? ""),
      fields: [
        { kind: "text", k: "name", label: "Name", max: 60 },
        { kind: "text", k: "exam", label: "Exam", max: 60, placeholder: "JEE Advanced" },
        { kind: "text", k: "rank", label: "Rank / result", max: 40, placeholder: "AIR 184" },
        { kind: "text", k: "score", label: "Score", max: 40, placeholder: "99.72 percentile" },
        { kind: "image", k: "photoUrl", label: "Photo (optional)" },
      ],
      make: () => ({ name: "Student name", exam: "", rank: "", score: "" }),
    },
    { kind: "text", k: "stripTitle", label: "Numbers strip: title", max: 60 },
    stats(4),
    { kind: "button", k: "button", label: "Strip button" },
  ],
  faculty: [
    kicker, heading, text(500),
    { kind: "strings", k: "points", label: "Highlights", max: 5, itemMax: 80, addLabel: "Add a highlight" },
    {
      kind: "list", k: "people", label: "Teachers", max: 16, addLabel: "Add a teacher",
      title: (p) => String(p.name ?? ""),
      fields: [
        { kind: "text", k: "name", label: "Name", max: 60 },
        { kind: "text", k: "subject", label: "Subject", max: 60, placeholder: "PHYSICS · JEE" },
        { kind: "text", k: "detail", label: "Background", max: 80, placeholder: "IIT Delhi · 14 years" },
        { kind: "textarea", k: "text", label: "About them", max: 240 },
        { kind: "text", k: "tag", label: "Tag", max: 40, placeholder: "FACULTY" },
        { kind: "image", k: "photoUrl", label: "Photo (optional)" },
      ],
      make: () => ({ name: "Teacher name", subject: "", detail: "", text: "", tag: "FACULTY" }),
    },
    { kind: "button", k: "button", label: "Button below" },
  ],
  faq: [
    { kind: "textarea", k: "quote", label: "Testimonial (leave empty to hide)", max: 500, rows: 4 },
    { kind: "text", k: "quoteName", label: "Who said it", max: 60 },
    { kind: "text", k: "quoteRole", label: "Their class / role", max: 80 },
    { kind: "text", k: "quoteNote", label: "Small note", max: 80 },
    kicker,
    { kind: "textarea", k: "heading", label: "FAQ heading", max: 160, rows: 2 },
    {
      kind: "list", k: "items", label: "Questions", max: 20, addLabel: "Add a question",
      title: (q) => String(q.q ?? ""),
      fields: [{ kind: "text", k: "q", label: "Question", max: 200 }, { kind: "textarea", k: "a", label: "Answer", max: 1000, rows: 4 }],
      make: () => ({ q: "New question?", a: "" }),
    },
  ],
  cta: [kicker, heading, text(), { kind: "button", k: "button", label: "Button" }],
  richText: [
    kicker, heading,
    { kind: "textarea", k: "body", label: "Text", max: 8000, rows: 10, hint: "Leave an empty line between paragraphs." },
    { kind: "select", k: "align", label: "Alignment", options: [["left", "Left"], ["center", "Centre"]] },
  ],
  imageText: [
    kicker, heading, text(2000),
    { kind: "image", k: "imageUrl", label: "Photo" },
    { kind: "select", k: "imageSide", label: "Photo side", options: [["right", "Right"], ["left", "Left"]] },
    { kind: "button", k: "button", label: "Button" },
  ],
  gallery: [
    kicker, heading,
    {
      kind: "list", k: "images", label: "Photos", max: 24, addLabel: "Add a photo",
      title: (i) => String(i.caption || (i.url ? "Photo" : "Empty photo")),
      fields: [{ kind: "image", k: "url", label: "Photo" }, { kind: "text", k: "caption", label: "Caption", max: 120 }],
      make: () => ({ id: newId("g"), url: "", caption: "" }),
    },
  ],
  contact: [
    { kind: "note", text: "Address, phone and email come from Header & footer → Contact details." },
    kicker, heading, text(),
    { kind: "toggle", k: "showForm", label: "Show the enquiry form", hint: "Enquiries arrive under Enquiries in your dashboard." },
    { kind: "text", k: "mapUrl", label: "Google Maps link (optional)", max: 500, placeholder: "https://maps.app.goo.gl/…" },
  ],
  embed: [
    kicker, heading, text(500),
    { kind: "select", k: "mode", label: "What to show", options: [["code", "My own embed code (HTML)"], ["url", "A link from YouTube, Google, PhET, GeoGebra…"]] },
    { kind: "textarea", k: "code", label: "Embed code (when “My own embed code” is chosen)", max: 200000, rows: 10, hint: "Paste the HTML you would put in Google Sites → Embed → Embed code. It runs in a locked box: it can’t see your website, logins or students’ data." },
    { kind: "text", k: "url", label: "Link (when “A link” is chosen)", max: 1000, placeholder: "https://phet.colorado.edu/sims/html/…", hint: "YouTube, Vimeo, Google Maps (embed link), Google Forms/Slides/Docs/Drive, Google Calendar, PhET, GeoGebra, Desmos, H5P, Scratch, CodePen, Canva, Padlet, Loom, Wordwall, Quizizz." },
    { kind: "number", k: "height", label: "Height (pixels)", min: 200, max: 2000, step: 10 },
    { kind: "select", k: "width", label: "Width", options: [["normal", "Normal"], ["wide", "Wide"], ["full", "Full width"]] },
    { kind: "text", k: "title", label: "Description for screen readers", max: 120, placeholder: "Hybridization simulation" },
  ],
}
