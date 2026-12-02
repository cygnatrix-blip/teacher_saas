import { expect, test } from "@playwright/test"
import { ADMIN, OWNER, signIn, watchErrors } from "./helpers"

test("super admin console pages load", async ({ page }) => {
  const errs = watchErrors(page)
  await signIn(page, "/platform/login", ADMIN, /\/platform\//)
  for (const p of ["teachers", "approvals", "domains", "storage", "integrations", "plans", "activity", "settings"]) {
    await page.goto(`/platform/${p}`)
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible()
    await expect(page.getByText(/Couldn’t load/)).toHaveCount(0)
  }
  errs.assertNone()
})

test("teacher console pages load for the owner", async ({ page }) => {
  const errs = watchErrors(page)
  await signIn(page, "/platform/login", OWNER, /\/rahulsir\/admin/)
  for (const p of ["", "/students", "/batches", "/attendance", "/fees", "/tests", "/exams", "/question-bank", "/materials", "/notices", "/team", "/enquiries", "/settings", "/settings?tab=institute"]) {
    await page.goto(`/rahulsir/admin${p}`)
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible()
    await expect(page.getByText(/Couldn’t load/)).toHaveCount(0)
  }
  await page.goto("/rahulsir/admin/settings?tab=institute")
  await expect(page.getByLabel("Institute name")).toHaveValue(/Rahul/)
  errs.assertNone()
})

test("super admin edits a plan and moves an institute to it", async ({ page }) => {
  const errs = watchErrors(page)
  await signIn(page, "/platform/login", ADMIN, /\/platform\/(teachers|approvals)/)
  await page.goto("/platform/plans")
  const card = page.locator(".platform-plan-grid .panel").nth(2)
  await card.getByRole("button", { name: "Edit plan" }).click()
  const form = page.locator("form.drawer")
  await form.getByLabel("Plan name").fill("Institute Plus")
  await form.getByLabel("Price per month (₹)").fill("2799")
  await form.getByLabel(/Most active students/).fill("")
  await form.getByRole("button", { name: "Save plan" }).click()
  await expect(page.getByText("Institute Plus saved")).toBeVisible()
  await expect(card).toContainText("Institute Plus · ₹2,799")
  await expect(card).toContainText("Unlimited active students")
  await page.reload()
  await expect(page.locator(".platform-plan-grid .panel").nth(2)).toContainText("Institute Plus · ₹2,799")

  await page.goto("/platform/subscriptions")
  const row = page.locator(".subscription-table .table-row:not(.table-head)").first()
  await row.locator("select").selectOption({ label: "Institute Plus" })
  await expect(page.getByText(/moved to Institute Plus/)).toBeVisible()
  await page.reload()
  await expect(page.locator(".subscription-table .table-row:not(.table-head)").first().locator("select option:checked")).toHaveText("Institute Plus")
  errs.assertNone()
})
