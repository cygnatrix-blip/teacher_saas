import { describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter } from "react-router"
import type { Tenant } from "../app/data"
import { SECTION_CATALOG, defaultSiteDoc, makeSection, sectionDefaults } from "./defaults"
import { SECTION_FIELDS } from "./inspector"
import { Rich, SiteView, themeStyle, type SiteContext } from "./render"
import { RESERVED_SLUGS, type Section, type SiteDoc, type SitePage } from "./types"

const tenant: Tenant = {
  slug: "rahulsir",
  domains: [],
  name: "Rahul Sharma",
  shortName: "RS",
  title: "Rahul Sir’s Studio",
  subject: "Maths",
  color: "#533afd",
  colorDark: "#4032c8",
  colorSoft: "#eeecff",
  phone: "+91 98765 43210",
  location: "Pune",
  experience: "",
  students: "",
  courses: [{ id: "b1", title: "Class 10 Maths", board: "CBSE", schedule: "Mon · 5:00 PM", fee: "₹1,500", seats: 4, color: "#533afd" }],
  site: {},
}

const ctx = (over: Partial<SiteContext> = {}): SiteContext => ({ base: "/rahulsir", slug: "rahulsir", instituteName: tenant.title, batches: tenant.courses!, mode: "live", ...over })

function renderSite(doc: SiteDoc, page: SitePage, c: Partial<SiteContext> = {}) {
  return render(
    <MemoryRouter>
      <SiteView doc={doc} page={page} ctx={ctx(c)} />
    </MemoryRouter>,
  )
}

describe("Rich text", () => {
  it("colours *starred* words, keeps line breaks, never renders HTML", () => {
    const { container } = render(<Rich text={"Learn with *clarity*\n<script>alert(1)</script>"} />)
    expect(container.querySelector("em")?.textContent).toBe("clarity")
    expect(container.querySelectorAll("br")).toHaveLength(1)
    expect(container.querySelector("script")).toBeNull()
    expect(container.textContent).toContain("<script>alert(1)</script>")
  })
})

describe("starter website", () => {
  const doc = defaultSiteDoc(tenant)

  it("has one home page, unique section ids and menu links that point somewhere", () => {
    expect(doc.pages.filter((p) => p.slug === "")).toHaveLength(1)
    const ids = doc.pages.flatMap((p) => p.sections.map((s) => s.id))
    expect(new Set(ids).size).toBe(ids.length)
    for (const m of doc.menu) {
      if (m.link.kind === "section") expect(ids).toContain(m.link.sectionId)
    }
    expect(doc.theme.brandName).toBe(tenant.title)
    expect(doc.footer.phone).toBe(tenant.phone)
  })

  it("every section type has defaults, a library entry and editor fields", () => {
    for (const c of SECTION_CATALOG) {
      expect(sectionDefaults(c.type)).toBeTruthy()
      expect(SECTION_FIELDS[c.type].length).toBeGreaterThan(0)
    }
    // Fresh copies: editing one new section never changes another.
    const a = makeSection("programmes") as Section<"programmes">
    const b = makeSection("programmes") as Section<"programmes">
    a.props.items![0].title = "Changed"
    expect(b.props.items![0].title).not.toBe("Changed")
    expect(a.id).not.toBe(b.id)
  })

  it("never uses an address reserved by the app", () => {
    for (const p of doc.pages) expect(RESERVED_SLUGS).not.toContain(p.slug)
  })
})

describe("SiteView", () => {
  const all: SiteDoc = (() => {
    const d = defaultSiteDoc(tenant)
    const home: SitePage = { id: "home", title: "Home", slug: "", sections: SECTION_CATALOG.map((c) => makeSection(c.type, tenant)) }
    const about: SitePage = { id: "about", title: "About us", slug: "about-us", sections: [makeSection("richText")] }
    return {
      ...d,
      pages: [home, about],
      menu: [
        { id: "m1", label: "About", link: { kind: "page", pageId: "about" }, children: [{ id: "m2", label: "Results", link: { kind: "section", sectionId: home.sections[5].id } }] },
        { id: "m3", label: "Docs", link: { kind: "url", href: "https://example.com/x", newTab: true } },
      ],
    }
  })()

  it("draws every section type, the menu and the footer", () => {
    renderSite(all, all.pages[0])
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("Learn with clarity")
    expect(screen.getByRole("heading", { name: "Class 10 Maths" })).toBeTruthy() // live batch card
    expect(screen.getByRole("option", { name: "Class 10 Maths" })).toBeTruthy() // and in the contact form
    expect(screen.getAllByText("Upcoming batches").length).toBeGreaterThan(0)
    expect(screen.getByRole("button", { name: /About/ })).toBeTruthy() // drop-down
    const docs = screen.getByRole("link", { name: "Docs" })
    expect(docs.getAttribute("href")).toBe("https://example.com/x")
    expect(docs.getAttribute("rel")).toContain("noopener")
    expect(screen.getByText(/All rights reserved/)).toBeTruthy()
  })

  it("resolves links for Classora addresses and for the institute's own domain", () => {
    const { unmount } = renderSite(all, all.pages[0])
    expect(screen.getAllByRole("link", { name: "About" })[0].getAttribute("href")).toBe("/rahulsir/about-us")
    expect(screen.getAllByRole("link", { name: "Student login" })[0].getAttribute("href")).toBe("/rahulsir/login")
    expect(screen.getAllByRole("link", { name: "Results" })[0].getAttribute("href")).toBe(`#${all.pages[0].sections[5].id}`)
    unmount()
    renderSite(all, all.pages[1], { base: "" })
    expect(screen.getAllByRole("link", { name: "About" })[0].getAttribute("href")).toBe("/about-us")
    // A section on another page: page path + anchor
    expect(screen.getAllByRole("link", { name: "Results" })[0].getAttribute("href")).toBe(`/#${all.pages[0].sections[5].id}`)
  })

  it("hides hidden sections from visitors but shows them in the editor", () => {
    const d = structuredClone(all)
    const target = d.pages[0].sections.find((s) => s.type === "results")!
    target.hidden = true
    const live = renderSite(d, d.pages[0])
    expect(screen.queryByText("TOP ACHIEVER")).toBeNull()
    live.unmount()
    const onSelect = vi.fn()
    renderSite(d, d.pages[0], { mode: "edit", onSelect })
    expect(screen.getByText("TOP ACHIEVER")).toBeTruthy()
    expect(screen.getByText(/Hidden · Results/)).toBeTruthy()
    fireEvent.click(screen.getByText("TOP ACHIEVER"))
    expect(onSelect).toHaveBeenCalledWith(target.id)
  })

  it("sends the enquiry form and thanks the visitor", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 201, headers: { "content-type": "application/json" } }))
    renderSite(all, all.pages[0])
    fireEvent.click(screen.getAllByRole("button", { name: /Enquire now/ })[0])
    const dialog = await screen.findByRole("dialog")
    fireEvent.change(within(dialog).getByLabelText("Your name"), { target: { value: "Priya Mehra" } })
    fireEvent.change(within(dialog).getByLabelText("Mobile number"), { target: { value: "+91 98765 43210" } })
    fireEvent.submit(within(dialog).getByRole("button", { name: /Request a callback/ }).closest("form")!)
    await waitFor(() => expect(within(dialog).getByText(/Thank you for reaching out/)).toBeTruthy())
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe("/api/v1/t/rahulsir/public/enquiries")
    expect(JSON.parse(String(init.body))).toMatchObject({ name: "Priya Mehra", phone: "+91 98765 43210", source: "home" })
  })

  it("does not send forms or open the enquiry pop-up in the editor preview", () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
    renderSite(all, all.pages[0], { mode: "edit", onSelect: () => undefined })
    fireEvent.click(screen.getAllByRole("button", { name: /Enquire now/ })[0])
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("embed code runs in a sandbox with no access to the site; links only from trusted services", () => {
    const d = structuredClone(all)
    const home = d.pages[0]
    home.sections = [
      { id: "e1", type: "embed", props: { heading: "Simulation", mode: "code", code: "<p>sim</p><script>1</script>", height: 500 } },
      { id: "e2", type: "embed", props: { mode: "url", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", title: "Video" } },
      { id: "e3", type: "embed", props: { mode: "url", url: "https://sites.google.com/view/x", title: "Blocked" } },
    ]
    renderSite(d, home)
    const sim = screen.getByTitle("Simulation") as HTMLIFrameElement
    expect(sim.getAttribute("srcdoc")).toContain("<p>sim</p>")
    const sandbox = sim.getAttribute("sandbox")!
    expect(sandbox).toContain("allow-scripts")
    expect(sandbox).not.toContain("allow-same-origin")
    expect(sandbox).not.toContain("allow-top-navigation")
    expect(sim.style.height).toBe("500px")
    expect(screen.getByTitle("Video").getAttribute("src")).toBe("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ")
    expect(screen.queryByTitle("Blocked")).toBeNull() // visitors see nothing for a refused link
  })

  it("applies the theme as CSS variables", () => {
    const s = themeStyle({ ...all, theme: { ...all.theme, primary: "#112233", radius: "sharp", buttonColor: "#445566" } }) as Record<string, unknown>
    expect(s["--site-primary"]).toBe("#112233")
    expect(s["--site-button"]).toBe("#445566")
    expect(s["--site-r"]).toBe(0.25)
  })
})

describe("icon registry", () => {
  it("includes one-letter icon names such as X (close buttons)", async () => {
    const icons = await import("../app/icons")
    for (const n of ["X", "Check", "Sigma", "ImagePlus", "Download"]) expect((icons as Record<string, unknown>)[n], n).toBeTruthy()
  })
})
