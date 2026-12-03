import { expect, test } from "@playwright/test"
import { OWNER, signIn, watchErrors } from "./helpers"

test("owner builds and publishes the website", async ({ page, context }) => {
  const errs = watchErrors(page)
  await signIn(page, "/platform/login", OWNER, /\/rahulsir\/admin/)
  await page.goto("/rahulsir/admin/website")
  await expect(page.getByRole("button", { name: /Add a section/ })).toBeVisible()
  const preview = page.locator(".builder-canvas")

  // 1. Edit the hero headline from the preview.
  await preview.locator(".site-edit-section").first().click()
  const headline = page.getByLabel("Headline")
  await headline.fill("Learn *maths* the easy way")
  await expect(preview.locator(".academy-hero h1 em")).toHaveText("maths")

  // 2. Reorder with the keyboard (same as dragging): move the 2nd section down one.
  const rows = page.locator(".builder-panel .section-row")
  const second = await rows.nth(1).locator(".section-row-main strong").textContent()
  await rows.nth(1).locator(".drag-handle").focus()
  await page.keyboard.press("Space") // pick up
  await page.waitForTimeout(200)
  await page.keyboard.press("ArrowDown")
  await page.waitForTimeout(200)
  await page.keyboard.press("Space") // drop
  await expect(rows.nth(2).locator(".section-row-main strong")).toHaveText(second!)

  // 3. Hide a section, add a gallery from the library.
  await rows.nth(3).getByRole("button", { name: "Hide section" }).click()
  await page.getByRole("button", { name: /Add a section/ }).click()
  await page.getByRole("dialog").getByRole("button", { name: /Photo gallery/ }).click()
  await expect(page.getByRole("complementary", { name: "Edit Gallery" })).toBeVisible()

  // 4. New page (added to the menu automatically).
  await page.getByRole("button", { name: "Pages" }).click()
  await page.getByRole("button", { name: /Add a page/ }).click()
  await page.getByLabel("Page name").fill("Admissions")
  await page.getByLabel("Page address").fill("admissions")

  // 5. Theme preset.
  await page.getByRole("button", { name: "Theme" }).click()
  await page.getByRole("button", { name: "Ocean" }).click()

  // 6. Undo / redo the theme change.
  await page.locator("body").click({ position: { x: 5, y: 5 } })
  await page.getByRole("button", { name: "Undo" }).click()
  await page.getByRole("button", { name: "Redo" }).click()

  // 7. Draft saves, then publish.
  await expect(page.getByText("Draft saved")).toBeVisible({ timeout: 15_000 })
  await page.getByRole("button", { name: /^Publish$/ }).click()
  await expect(page.getByText("Your website is live")).toBeVisible()
  await expect(page.getByRole("button", { name: /Published/ })).toBeDisabled()

  // The public site shows it.
  const site = await context.newPage()
  await site.goto("/rahulsir")
  await expect(site.locator(".academy-hero h1 em")).toHaveText("maths")
  await expect(site.locator(".academy")).toHaveAttribute("style", /--site-primary: #2563eb/)
  await expect(site.locator(".site-gallery")).toHaveCount(0) // empty gallery shows nothing to visitors
  await site.getByRole("link", { name: "Admissions" }).first().click()
  await expect(site).toHaveURL(/\/rahulsir\/admissions$/)
  await expect(site.getByRole("heading", { level: 1 })).toHaveText("Admissions")
  errs.assertNone()
})

test("owner adds a simulation (embed code) to a new page and it runs for visitors", async ({ page, context }) => {
  await signIn(page, "/platform/login", OWNER, /\/rahulsir\/admin/)
  await page.goto("/rahulsir/admin/website")
  await page.getByRole("button", { name: "Pages" }).click()
  await page.getByRole("button", { name: /Add a page/ }).click()
  await page.getByLabel("Page name").fill("Simulation")
  await page.getByLabel("Page address").fill("simulation")
  await page.locator(".page-row", { hasText: "Simulation" }).locator(".section-row-main").click()
  await page.getByRole("button", { name: /Add a section/ }).click()
  await page.getByRole("dialog").getByRole("button", { name: /Embed \/ simulation/ }).click()
  await page.getByLabel(/Embed code/).fill('<!doctype html><h1 id="out">Hybridization sim</h1><script>document.getElementById("out").textContent += " ready"; try { localStorage.getItem("classora-auth"); document.body.dataset.storage = "open" } catch (e) { document.body.dataset.storage = "blocked" }</script>')
  await page.getByLabel(/Description for screen readers/).fill("Hybridization simulation")
  await expect(page.getByText("Draft saved")).toBeVisible({ timeout: 15_000 })
  await page.getByRole("button", { name: /^Publish$/ }).click()
  await expect(page.getByText("Your website is live")).toBeVisible()

  const site = await context.newPage()
  await site.goto("/rahulsir/simulation")
  const frame = site.frameLocator('iframe[title="Hybridization simulation"]')
  await expect(frame.locator("#out")).toHaveText("Hybridization sim ready")
  // Sandboxed: the code can't read Classora's storage (where sign-in tokens live).
  await expect(frame.locator("body")).toHaveAttribute("data-storage", "blocked")
  await expect(site.getByRole("link", { name: "Simulation" }).first()).toBeVisible() // in the menu
})

test("staff can't open the website editor", async ({ page }) => {
  await signIn(page, "/platform/login", "priya@demo.classora.in", /\/rahulsir\/admin/)
  await page.goto("/rahulsir/admin/website")
  await expect(page.getByRole("button", { name: /Add a section/ })).toHaveCount(0)
})
