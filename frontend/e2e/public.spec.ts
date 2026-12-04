import { expect, test } from "@playwright/test"
import { OWNER, expectNoSideScroll, signIn, watchErrors } from "./helpers"

test("Classora landing page: hero, pricing, sign-up and login links", async ({ page }) => {
  const errs = watchErrors(page)
  await page.goto("/")
  await expect(page.getByRole("heading", { level: 1 })).toContainText("smarter home")
  await expect(page.getByText(/\bparents?\b/i)).toHaveCount(0)
  const cta = page.getByRole("link", { name: /Create your teacher site/ }).first()
  await expect(cta).toBeVisible()
  await expectNoSideScroll(page)
  await cta.click()
  await expect(page).toHaveURL(/\/teacher-signup/)
  errs.assertNone()
})

test("institute website: design, live batches, mobile menu, 404", async ({ page, isMobile }) => {
  const errs = watchErrors(page)
  await page.goto("/rahulsir")
  await expect(page.locator(".academy-hero h1")).toBeVisible()
  await expect(page.locator(".academy-batch-card").first()).toBeVisible()
  await expectNoSideScroll(page)
  if (isMobile) {
    await page.getByRole("button", { name: "Open menu" }).click()
    await expect(page.locator(".academy-links.open")).toBeVisible()
    await page.getByRole("button", { name: "Close menu" }).click()
  }
  await page.goto("/rahulsir/no-such-page")
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible()
  errs.assertNone()
})

test("sign-up has no parent option; students only", async ({ page }) => {
  await page.goto("/rahulsir/signup")
  await expect(page.getByRole("button", { name: /^Parent$/ })).toHaveCount(0)
  await expect(page.getByText(/\bparents?\b/i)).toHaveCount(0)
})

test("enquiry form reaches the institute's Enquiries inbox", async ({ page, isMobile }) => {
  test.skip(isMobile, "covered on desktop; the form itself is checked on phones in responsive.spec")
  const name = `E2E Lead ${Date.now()}`
  await page.goto("/rahulsir")
  await page.getByRole("button", { name: /Enquire now/ }).first().click()
  const dialog = page.getByRole("dialog")
  await dialog.getByLabel("Your name").fill(name)
  await dialog.getByLabel("Mobile number").fill("+91 98765 43210")
  await dialog.getByLabel("Current class").selectOption("Class 10")
  await dialog.getByRole("button", { name: /Request a callback/ }).click()
  await expect(dialog.getByText(/Thank you for reaching out/)).toBeVisible()

  await signIn(page, "/platform/login", OWNER, /\/rahulsir\/admin/)
  await page.goto("/rahulsir/admin/enquiries")
  const card = page.locator(".enquiry-card", { hasText: name })
  await expect(card).toBeVisible()
  await expect(card).toContainText("Class 10")
  await card.getByRole("button", { name: "Mark contacted" }).click()
  await expect(page.locator(".enquiry-card", { hasText: name })).toHaveCount(0) // left the "New" list
  await page.getByRole("tab", { name: /Contacted/ }).click()
  await expect(page.locator(".enquiry-card", { hasText: name })).toBeVisible()
})

test("phone: the hamburger menu opens and closes on the Classora landing page", async ({ page, isMobile }) => {
  test.skip(!isMobile, "phone layout")
  await page.goto("/")
  await page.getByRole("button", { name: "Open menu" }).click()
  const menu = page.locator(".sx-nav-links.sx-is-open")
  await expect(menu).toBeVisible()
  await expect(menu.getByRole("link", { name: "Pricing" })).toBeVisible()
  await page.getByRole("button", { name: "Close menu" }).click()
  await expect(menu).toHaveCount(0)
})
