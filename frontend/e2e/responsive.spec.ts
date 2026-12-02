import { expect, test } from "@playwright/test"
import { expectNoSideScroll } from "./helpers"

const PUBLIC = ["/", "/teacher-signup", "/platform/login", "/rahulsir", "/rahulsir/login", "/rahulsir/signup"]

for (const path of PUBLIC) {
  test(`no sideways scrolling: ${path}`, async ({ page }) => {
    await page.goto(path)
    await page.waitForLoadState("networkidle")
    await expectNoSideScroll(page)
  })
}

test("enquiry pop-up fits a phone screen", async ({ page, isMobile }) => {
  test.skip(!isMobile, "phone layout")
  await page.goto("/rahulsir")
  await page.getByRole("button", { name: "Open menu" }).click()
  await page.locator(".academy-mobile-actions").getByRole("button", { name: /Enquire/ }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toBeVisible()
  const box = await dialog.boundingBox()
  const vw = page.viewportSize()!.width
  expect(box!.x).toBeGreaterThanOrEqual(0)
  expect(box!.x + box!.width).toBeLessThanOrEqual(vw + 1)
})
