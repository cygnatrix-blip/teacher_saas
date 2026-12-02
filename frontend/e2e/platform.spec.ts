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
