import { expect, test } from "@playwright/test"
import { STUDENT, expectNoSideScroll, signIn, watchErrors } from "./helpers"

test("student signs in on the institute page and uses the portal", async ({ page }) => {
  const errs = watchErrors(page)
  await signIn(page, "/rahulsir/login", STUDENT, /\/rahulsir\/app/)
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible()
  await expectNoSideScroll(page)
  for (const p of ["attendance", "fees", "tests", "exams", "materials", "notices", "profile"]) {
    await page.goto(`/rahulsir/app/${p}`)
    await expect(page.locator(".loading-line")).toHaveCount(0)
    await expect(page.getByText(/Couldn’t load/)).toHaveCount(0)
    await expectNoSideScroll(page)
  }
  await expect(page.getByText("Email verified")).toBeVisible()
  await expect(page.getByText(/linked children|parent account/i)).toHaveCount(0)
  errs.assertNone()
})

test("students are sent away from the teacher console", async ({ page }) => {
  await signIn(page, "/rahulsir/login", STUDENT, /\/rahulsir\/app/)
  await page.goto("/rahulsir/admin")
  await expect(page).not.toHaveURL(/\/rahulsir\/admin$/)
})
