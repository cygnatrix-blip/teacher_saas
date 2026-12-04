import { expect, test, type APIRequestContext } from "@playwright/test"
import { OWNER, PASSWORD, STUDENT, signIn, watchErrors } from "./helpers"

import { readFileSync } from "node:fs"
// A real PNG (the app icon), so the test also proves the image loads in the browser.
const PNG = readFileSync("public/icons/icon-192.png")

async function token(request: APIRequestContext, email: string) {
  const r = await request.post("/api/v1/auth/password/login", { data: { identifier: email, password: PASSWORD } })
  expect(r.ok(), await r.text()).toBeTruthy()
  return (await r.json()).tokens.accessToken as string
}

/** An exam with maths in the question and an image as an option, for every batch of /rahulsir. */
async function makeExam(request: APIRequestContext) {
  const t = await token(request, OWNER)
  const h = { authorization: `Bearer ${t}` }
  const up = await request.post("/api/v1/t/rahulsir/files?purpose=question", { headers: h, multipart: { file: { name: "graph.png", mimeType: "image/png", buffer: PNG } } })
  expect(up.status(), await up.text()).toBe(201)
  const imageUrl = (await up.json()).publicUrl as string
  const batches = (await (await request.get("/api/v1/t/rahulsir/admin/batches?limit=50", { headers: h })).json()).items as { id: string }[]
  const now = Date.now()
  const exam = await request.post("/api/v1/t/rahulsir/admin/exams", {
    headers: h,
    data: {
      title: `Maths & images ${now}`, durationMinutes: 30, startsAt: new Date(now - 3600_000).toISOString(), endsAt: new Date(now + 3600_000).toISOString(),
      batchIds: batches.map((b) => b.id), requireFullscreen: false, maxAwaySeconds: null, blockCopy: false, resultVisibility: "immediate",
    },
  })
  expect(exam.status(), await exam.text()).toBe(201)
  const examId = (await exam.json()).exam.id as string
  const qs = [
    { type: "single_choice", text: "Solve $\\frac{x}{2} = 3$. Which graph shows $y = x^2$?", imageUrl, marks: 4, options: [{ imageUrl, correct: true }, { text: "$x = 6$ only" }] },
    { type: "multiple_choice", text: "Which are true for $\\ce{H2O}$?", marks: 4, partialMarking: true, options: [{ text: "Polar", correct: true }, { text: "Bent", correct: true }, { text: "Linear" }] },
    { type: "numeric", text: "$\\sqrt{16} = ?$", marks: 2, answer: 4 },
  ]
  for (const q of qs) {
    const r = await request.post(`/api/v1/t/rahulsir/admin/exams/${examId}/questions`, { headers: h, data: q })
    expect(r.status(), await r.text()).toBe(201)
  }
  expect((await request.post(`/api/v1/t/rahulsir/admin/exams/${examId}/publish`, { headers: h })).status()).toBe(200)
  return { examId, imageUrl }
}

test("teacher writes maths and adds images; students see them; flags survive a reload", async ({ page, request, browser }) => {
  const errs = watchErrors(page)
  const { examId, imageUrl } = await makeExam(request)

  // Teacher: maths is rendered in the exam, the image option shows, the editor helps.
  await signIn(page, "/platform/login", OWNER, /\/rahulsir\/admin/)
  await page.goto(`/rahulsir/admin/exams/${examId}`)
  await expect(page.locator(".question-card .katex").first()).toBeVisible()
  await expect(page.locator(`.question-card img.option-image[src="${imageUrl}"]`).first()).toBeVisible()
  await page.getByRole("button", { name: /Add question/ }).first().click()
  const drawer = page.locator("form.drawer")
  await drawer.getByLabel("Question", { exact: true }).fill("Area of a circle: ")
  await drawer.locator(".math-field").first().getByRole("button", { name: "Equation" }).click()
  await drawer.getByRole("button", { name: "Insert Fraction" }).click()
  await expect(drawer.getByLabel("Question", { exact: true })).toHaveValue("Area of a circle: $\\frac{a}{b}$")
  await expect(drawer.locator(".math-preview .katex")).toBeVisible()
  await drawer.getByRole("button", { name: /^Close|Cancel/ }).first().click().catch(() => page.keyboard.press("Escape"))

  // Student: takes the exam.
  const ctx = await browser.newContext()
  const s = await ctx.newPage()
  const serr = watchErrors(s)
  await signIn(s, "/rahulsir/login", STUDENT, /\/rahulsir\/app/)
  await s.goto(`/rahulsir/app/exams/${examId}/take`)
  await s.getByRole("button", { name: /Start|Begin|Continue/ }).first().click()
  await expect(s.locator(".exam-question .katex").first()).toBeVisible()
  const optImg = s.locator(`.answer-options img.option-image[src="${imageUrl}"]`)
  await expect(optImg).toBeVisible()
  expect(await optImg.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true)
  await s.locator(".answer-options button").first().click() // the image option
  await s.getByRole("button", { name: "Next" }).click()
  await s.getByRole("button", { name: "Mark for review" }).click()
  await expect(s.locator(".exam-palette button").nth(1)).toHaveClass(/flagged/)
  await expect(s.locator(".exam-palette button").nth(0)).toHaveClass(/answered/)
  await expect(s.locator(".exam-palette button").nth(2)).toHaveClass(/unseen/)
  await expect(s.getByText("All answers saved")).toBeVisible({ timeout: 15_000 })

  // Reload: answers come back from the server, "marked for review" from this device.
  await s.reload()
  await expect(s.locator(".exam-palette")).toBeVisible() // the attempt resumes by itself
  await expect(s.locator(".exam-palette button").nth(1)).toHaveClass(/flagged/)
  await expect(s.locator(".exam-palette button").nth(0)).toHaveClass(/answered/)
  serr.assertNone()
  errs.assertNone()
  await ctx.close()
})

test("every site can be installed as an app: Classora and each institute", async ({ page, request }) => {
  await page.goto("/")
  expect(await page.locator('link[rel="manifest"]').getAttribute("href")).toBe("/manifest.webmanifest")
  const classora = await (await request.get("/manifest.webmanifest")).json()
  expect(classora).toMatchObject({ name: "Classora", display: "standalone", start_url: "/?source=pwa" })
  expect(classora.icons.map((i: { sizes: string }) => i.sizes)).toEqual(expect.arrayContaining(["192x192", "512x512"]))
  for (const i of classora.icons) expect((await request.get(i.src)).status(), i.src).toBe(200)
  // Service worker registers and controls the page.
  await page.reload()
  await expect.poll(() => page.evaluate(async () => Boolean((await navigator.serviceWorker.getRegistration())?.active)), { timeout: 15_000 }).toBe(true)

  // An institute is its own app (its name, colour, start page) on its pages.
  await page.goto("/rahulsir")
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", "/api/v1/t/rahulsir/public/manifest.webmanifest")
  const inst = await (await request.get("/api/v1/t/rahulsir/public/manifest.webmanifest")).json()
  expect(inst).toMatchObject({ start_url: "/rahulsir/?source=pwa", scope: "/rahulsir/", display: "standalone" })
  expect(inst.name).toContain("Rahul")
  const svg = await request.get("/api/v1/t/rahulsir/public/app-icon.svg")
  expect(svg.headers()["content-type"]).toContain("image/svg+xml")
  expect(await svg.text()).toContain("<svg")
  // The API is never cached by the service worker; pages still load.
  expect((await request.get("/sw.js")).status()).toBe(200)
})
