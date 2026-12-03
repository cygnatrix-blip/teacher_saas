/**
 * Starting content: the section library (what "Add section" offers, with sample text
 * from the Classora institute design) and the first website an institute gets.
 */
import type { Tenant } from "../app/data"
import type { IconName, Section, SectionPropsMap, SectionType, SiteDoc, SitePage } from "./types"

export const newId = (prefix = "x") => `${prefix}${Math.random().toString(36).slice(2, 9)}${Date.now().toString(36).slice(-3)}`

/** What the "Add section" library shows. */
export const SECTION_CATALOG: { type: SectionType; label: string; description: string; icon: string }[] = [
  { type: "hero", label: "Hero banner", description: "Big headline, buttons, photo and key numbers", icon: "Sparkles" },
  { type: "proof", label: "Exams / boards strip", description: "A row of short labels, like CBSE · JEE · NEET", icon: "Tags" },
  { type: "programmes", label: "Programmes", description: "Cards for each course or programme", icon: "BookOpen" },
  { type: "batches", label: "Upcoming batches", description: "Your public batches, kept up to date automatically", icon: "CalendarDays" },
  { type: "features", label: "Why choose us", description: "Your approach, with a progress card or a photo", icon: "Target" },
  { type: "results", label: "Results & toppers", description: "Top students and result numbers", icon: "Trophy" },
  { type: "faculty", label: "Teachers", description: "Profiles of your teachers", icon: "Users" },
  { type: "faq", label: "Testimonial & FAQ", description: "A quote from a student and common questions", icon: "MessageCircleQuestion" },
  { type: "cta", label: "Call to action", description: "Coloured banner with one button", icon: "Megaphone" },
  { type: "richText", label: "Text", description: "A heading and paragraphs", icon: "AlignLeft" },
  { type: "imageText", label: "Image + text", description: "A photo beside a heading, text and a button", icon: "Image" },
  { type: "gallery", label: "Photo gallery", description: "A grid of photos with captions", icon: "Images" },
  { type: "contact", label: "Contact & enquiry form", description: "Address, phone, map link and an enquiry form", icon: "Mail" },
  { type: "embed", label: "Embed / simulation", description: "A video, map, form, PhET or GeoGebra, or your own HTML code", icon: "Code" },
]

const enquiry = { kind: "enquiry" } as const

/** Default content for a newly added section. */
export function sectionDefaults<T extends SectionType>(type: T, t?: Pick<Tenant, "title" | "subject">): SectionPropsMap[T] {
  const name = t?.title || "our institute"
  const d: { [K in SectionType]: SectionPropsMap[K] } = {
    hero: {
      overline: "Trusted learning since 2012",
      headline: "Learn with clarity. Achieve with *confidence.*",
      text: "Personal mentoring, exceptional faculty and a proven learning system that helps every student realise their potential.",
      primary: { label: "Explore programmes", link: { kind: "batches" } },
      secondary: { label: "Book a free class", link: enquiry },
      stats: [
        { value: "12+", label: "years of excellence" },
        { value: "4,200+", label: "students mentored" },
        { value: "96%", label: "student satisfaction" },
      ],
      imageUrl: "/images/institute-classroom.webp",
      badgeTitle: "38 students above 95%",
      badgeText: "Our 2024 result",
      liveText: "Classes are live today",
    },
    proof: { title: "Focused preparation for", items: ["CBSE", "JEE", "NEET", "OLYMPIADS", "FOUNDATION"] },
    programmes: {
      kicker: "Programmes that build futures",
      heading: "The right path for every *ambition.*",
      text: "Carefully structured learning journeys that balance deep understanding, consistent practice and personal attention.",
      items: [
        { id: newId("p"), tag: "ENGINEERING", title: "JEE Main + Advanced", text: "Concept-first preparation with structured problem solving, weekly tests and personal mentoring.", meta: "Classes 11–12 & Droppers", point: "Weekly tests & reports", icon: "target", tone: "coral", button: { label: "View programme", link: enquiry } },
        { id: newId("p"), tag: "MEDICAL", title: "NEET-UG", text: "Strong fundamentals, NCERT mastery and a rigorous test series designed for medical aspirants.", meta: "2-year & 1-year programmes", point: "Weekly tests & reports", icon: "award", tone: "teal", button: { label: "View programme", link: enquiry } },
        { id: newId("p"), tag: "FOUNDATION", title: "School + Olympiads", text: "Build lasting confidence in Maths and Science while preparing for boards and Olympiads.", meta: "Classes 8–10", point: "Weekly tests & reports", icon: "book", tone: "blue", button: { label: "View programme", link: enquiry } },
      ],
    },
    batches: {
      kicker: "Upcoming batches",
      heading: "Find a batch that fits your *goals.*",
      text: "Choose a focused batch led by a specialist teacher. Seats are limited so every student gets attention.",
      note: "New admissions currently open",
      helpTitle: "Not sure which batch is right?",
      helpText: "We’ll match the student’s class, goals and schedule.",
      helpButton: "Help me choose",
    },
    features: {
      kicker: "Why students thrive here",
      heading: "Personal attention. Measurable *progress.*",
      text: "We look beyond marks to understand how each student learns. Every lesson, test and mentor conversation works together to create steady, visible growth.",
      items: [
        { id: newId("f"), icon: "users", title: "Small, focused batches", text: "Limited class sizes ensure every question is heard and answered." },
        { id: newId("f"), icon: "target", title: "Weekly diagnostics", text: "Regular assessments reveal strengths and close learning gaps early." },
        { id: newId("f"), icon: "award", title: "Clear progress reports", text: "Attendance, test scores and mentor notes, all in the student app." },
      ],
      visual: "progress",
      imageUrl: "",
      card: {
        name: "Riya Sharma", label: "Class 12 · JEE", score: "87%",
        rows: [{ label: "Physics", value: "91%" }, { label: "Chemistry", value: "84%" }, { label: "Mathematics", value: "88%" }],
        note: "Excellent improvement in Mechanics. Next focus: Organic Chemistry.",
      },
    },
    results: {
      kicker: "Results that speak for themselves",
      heading: "Their hard work. Our *proudest moments.*",
      text: "Celebrating students who turned consistency and guidance into exceptional results.",
      people: [
        { id: newId("r"), name: "Aditi Singh", exam: "JEE Advanced", rank: "AIR 184", score: "99.72 percentile" },
        { id: newId("r"), name: "Rohan Kumar", exam: "NEET-UG", rank: "AIR 426", score: "695 / 720" },
        { id: newId("r"), name: "Meera Shah", exam: "CBSE Class 12", rank: "School topper", score: "98.6%" },
      ],
      stripTitle: "2024 AT A GLANCE",
      stats: [
        { value: "92", label: "JEE selections" },
        { value: "64", label: "NEET selections" },
        { value: "38", label: "students above 95%" },
      ],
      button: { label: "Talk to us", link: enquiry },
    },
    faculty: {
      kicker: "Teachers who truly care",
      heading: "Learn from mentors who make every concept *click.*",
      text: "Every mentor brings deep expertise, patience and personal accountability.",
      points: ["Average 10+ years teaching experience", "IIT, NIT and top university alumni", "Dedicated one-to-one mentor hours"],
      people: [
        { id: newId("t"), name: "Arvind Mehta", subject: "PHYSICS · JEE", detail: "IIT Delhi · 14 years", tag: "FACULTY", text: "Makes complex mechanics visual, practical and surprisingly simple." },
        { id: newId("t"), name: "Dr. Neha Pillai", subject: "CHEMISTRY · NEET", detail: "PhD Chemistry · 11 years", tag: "FACULTY", text: "Known for NCERT precision and memorable organic chemistry shortcuts." },
        { id: newId("t"), name: "Ritesh Sharma", subject: "MATHEMATICS", detail: "NIT Trichy · 12 years", tag: "FACULTY", text: "Builds confidence through clear reasoning and carefully graded practice." },
      ],
      button: { label: "Talk to a teacher", link: enquiry },
    },
    faq: {
      quote: `${name} did more than improve my marks. My mentor helped me become confident, consistent and genuinely curious about learning.`,
      quoteName: "Ananya Mehra",
      quoteRole: "Student · Class 11",
      quoteNote: "Trusted by 1,800+ students",
      kicker: "Before you join",
      heading: "Questions students often ask.",
      items: [
        { id: newId("q"), q: "Can I attend a trial class before enrolling?", a: "Yes. Every student can attend a free counselling session and trial class before choosing a programme or batch." },
        { id: newId("q"), q: "How do I see my progress?", a: "Sign in to the student app to see attendance, test results, fees and study material, any time." },
        { id: newId("q"), q: "Are online classes and recordings available?", a: "Selected programmes include live online access, class recordings and digital study materials for revision." },
      ],
    },
    cta: {
      kicker: "Admissions open",
      heading: "Let’s find the right learning path for you.",
      text: "Speak with an academic counsellor or book a free trial class. No pressure, just clear guidance.",
      button: { label: "Book a free counselling session", link: enquiry },
    },
    richText: { kicker: "", heading: "About us", body: `${name} has helped students learn with clarity and confidence.\n\nWrite your story here: how you started, how you teach, and what makes you different.`, align: "left" },
    imageText: { kicker: "Our campus", heading: "A calm place to learn", text: "Bright classrooms, a library and quiet study rooms, a short walk from the metro.", imageUrl: "/images/institute-classroom.webp", imageSide: "right", button: { label: "Visit us", link: enquiry } },
    gallery: { kicker: "Life at the institute", heading: "Gallery", images: [] },
    contact: { kicker: "Get in touch", heading: "Visit us or send a message", text: "We reply within one working day.", showForm: true, mapUrl: "" },
    embed: { kicker: "", heading: "Simulation", text: "", mode: "code", url: "", code: "", height: 640, width: "wide", title: "" },
  }
  return structuredClone(d[type]) as SectionPropsMap[T]
}

export const makeSection = (type: SectionType, t?: Pick<Tenant, "title" | "subject">): Section =>
  ({ id: newId("s"), type, props: sectionDefaults(type, t) }) as Section

/** The first website an institute gets: the design's home page, filled with its own details. */
export function defaultSiteDoc(t: Tenant): SiteDoc {
  const legacy = t.site ?? {}
  const hero = sectionDefaults("hero", t)
  if (legacy.hero?.headline) hero.headline = legacy.hero.headline
  if (legacy.hero?.badge) hero.overline = legacy.hero.badge
  if (t.tagline) hero.text = t.tagline
  const stats = (legacy.results?.stats ?? []).filter((s) => s.value && s.label).slice(0, 3)
  if (stats.length) hero.stats = stats.map((s) => ({ value: s.value, label: s.label }))
  const faq = sectionDefaults("faq", t)
  const firstQuote = legacy.results?.testimonials?.[0]
  if (firstQuote?.quote) Object.assign(faq, { quote: firstQuote.quote, quoteName: firstQuote.name, quoteRole: firstQuote.role ?? "" })
  const features = sectionDefaults("features", t)
  if (legacy.about?.highlights?.length) {
    features.items = legacy.about.highlights.slice(0, 4).map((h) => ({ id: newId("f"), icon: "check" as IconName, title: h.title, text: h.text }))
  }

  const sec = <T extends SectionType>(type: T, props: SectionPropsMap[T]) => ({ id: newId("s"), type, props }) as Section
  const home: SitePage = {
    id: "home",
    title: "Home",
    slug: "",
    sections: [
      sec("hero", hero),
      sec("proof", sectionDefaults("proof", t)),
      sec("batches", sectionDefaults("batches", t)),
      sec("features", features),
      sec("results", sectionDefaults("results", t)),
      sec("faq", faq),
      sec("cta", sectionDefaults("cta", t)),
    ],
  }
  const byType = (type: SectionType) => home.sections.find((s) => s.type === type)!.id
  return {
    version: 2,
    theme: {
      primary: "#ed7555",
      secondary: "#10223e",
      accent: "#23857c",
      background: "#fffdf8",
      headingFont: "Manrope",
      bodyFont: "DM Sans",
      radius: "soft",
      logoUrl: t.logoUrl ?? "",
      faviconUrl: "",
      brandName: t.title,
      brandTagline: t.subject?.slice(0, 40) ?? "",
    },
    announcement: { enabled: true, text: "Admissions open for this year", button: { label: "Book a free counselling session", link: enquiry } },
    header: { showLogin: true, loginLabel: "Student login", cta: { label: "Enquire now", link: enquiry } },
    menu: [
      { id: newId("m"), label: "Batches", link: { kind: "section", sectionId: byType("batches") } },
      { id: newId("m"), label: "Why us", link: { kind: "section", sectionId: byType("features") } },
      { id: newId("m"), label: "Results", link: { kind: "section", sectionId: byType("results") } },
      { id: newId("m"), label: "FAQ", link: { kind: "section", sectionId: byType("faq") } },
    ],
    footer: {
      about: legacy.about?.intro || t.bio?.slice(0, 300) || "Helping students learn deeply, think independently and achieve with confidence.",
      columns: [
        {
          id: newId("c"),
          title: "Explore",
          links: [
            { id: newId("m"), label: "Upcoming batches", link: { kind: "batches" } },
            { id: newId("m"), label: "Results", link: { kind: "section", sectionId: byType("results") } },
          ],
        },
        {
          id: newId("c"),
          title: "For students",
          links: [
            { id: newId("m"), label: "Student login", link: { kind: "login" } },
            { id: newId("m"), label: "Join classes", link: { kind: "signup" } },
            { id: newId("m"), label: "Contact us", link: enquiry },
          ],
        },
      ],
      address: t.location ?? "",
      phone: t.phone ?? "",
      email: t.email ?? "",
      socials: legacy.contact?.whatsapp ? [{ id: newId("so"), network: "whatsapp", url: `https://wa.me/${legacy.contact.whatsapp.replace(/\D/g, "")}` }] : [],
    },
    pages: [home],
  }
}
