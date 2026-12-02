import { useState } from "react"
import { describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"
import type { Tenant } from "../app/data"
import { defaultSiteDoc } from "./defaults"
import { Fields, LinkPicker, type FieldSpec } from "./fields"
import { SECTION_FIELDS } from "./inspector"
import type { SiteLink } from "./types"

const doc = defaultSiteDoc({ slug: "t", domains: [], name: "T", shortName: "T", title: "Test Institute", subject: "", color: "#533afd", colorDark: "#000000", colorSoft: "#ffffff", phone: "", location: "", experience: "", students: "" } as Tenant)

/** Fields with real state, so typing behaves like in the editor. */
function Harness({ specs, initial, onChange }: { specs: FieldSpec[]; initial: Record<string, unknown>; onChange: (v: Record<string, unknown>) => void }) {
  const [v, setV] = useState(initial)
  return (
    <Fields
      specs={specs}
      value={v}
      onChange={(n) => {
        setV(n)
        onChange(n)
      }}
      doc={doc}
      slug="t"
    />
  )
}

describe("editor fields", () => {
  it("edits text and keeps the other properties", () => {
    const onChange = vi.fn()
    render(<Harness specs={SECTION_FIELDS.cta} initial={{ heading: "Old", text: "Keep me" }} onChange={onChange} />)
    fireEvent.change(screen.getByLabelText(/^Heading/), { target: { value: "New *heading*" } })
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ heading: "New *heading*", text: "Keep me" }))
  })

  it("respects the length limit shown to the owner", () => {
    render(<Harness specs={[{ kind: "text", k: "t", label: "Title", max: 10 }]} initial={{ t: "" }} onChange={() => undefined} />)
    expect((screen.getByLabelText("Title") as HTMLInputElement).maxLength).toBe(10)
  })

  it("adds, edits and removes list items", () => {
    const onChange = vi.fn()
    render(<Harness specs={SECTION_FIELDS.faq.filter((f) => f.kind === "list")} initial={{ items: [] }} onChange={onChange} />)
    fireEvent.click(screen.getByRole("button", { name: /Add a question/ }))
    let items = onChange.mock.lastCall![0].items as { id: string; q: string }[]
    expect(items).toHaveLength(1)
    expect(items[0].id).toBeTruthy()
    fireEvent.change(screen.getByLabelText("Question"), { target: { value: "Is there a trial class?" } })
    items = onChange.mock.lastCall![0].items
    expect(items[0].q).toBe("Is there a trial class?")
    fireEvent.click(screen.getByRole("button", { name: "Remove" }))
    expect(onChange.mock.lastCall![0].items).toHaveLength(0)
  })

  it("stops adding at the maximum", () => {
    const items = Array.from({ length: 4 }, (_, i) => ({ id: `s${i}`, value: String(i), label: "x" }))
    render(<Harness specs={SECTION_FIELDS.hero.filter((f) => f.kind === "list")} initial={{ stats: items }} onChange={() => undefined} />)
    expect(screen.queryByRole("button", { name: /Add a number/ })).toBeNull()
  })

  it("link picker: pages, sections and safe web links", () => {
    const onChange = vi.fn()
    function L() {
      const [v, setV] = useState<SiteLink>({ kind: "none" })
      return <LinkPicker doc={doc} value={v} onChange={(n) => { setV(n); onChange(n) }} />
    }
    render(<L />)
    const kind = screen.getByLabelText("Goes to")
    fireEvent.change(kind, { target: { value: "page" } })
    expect(onChange).toHaveBeenLastCalledWith({ kind: "page", pageId: "home" })
    fireEvent.change(kind, { target: { value: "section" } })
    expect(onChange.mock.lastCall![0]).toMatchObject({ kind: "section", sectionId: doc.pages[0].sections[0].id })
    fireEvent.change(kind, { target: { value: "url" } })
    fireEvent.change(screen.getByLabelText("Address"), { target: { value: "javascript:alert(1)" } })
    expect(screen.getByText(/Start with https:\/\//)).toBeTruthy()
    fireEvent.change(screen.getByLabelText("Address"), { target: { value: "https://wa.me/919876543210" } })
    expect(screen.queryByText(/Start with https:\/\//)).toBeNull()
  })

  it("uploads an image and stores its public address", async () => {
    const upload = vi.spyOn(await import("../app/files"), "uploadFile").mockResolvedValue({ file: {} as never, publicUrl: "/api/v1/t/t/files/00000000-0000-0000-0000-000000000000/public" })
    const onChange = vi.fn()
    render(<Harness specs={[{ kind: "image", k: "imageUrl", label: "Photo" }]} initial={{}} onChange={onChange} />)
    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [new File(["x"], "a.png", { type: "image/png" })] } })
    await vi.waitFor(() => expect(onChange).toHaveBeenCalledWith({ imageUrl: "/api/v1/t/t/files/00000000-0000-0000-0000-000000000000/public" }))
    expect(upload).toHaveBeenCalledWith("t", expect.any(File), "branding")
  })
})
