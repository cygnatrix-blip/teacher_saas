import { expect, type Page } from "@playwright/test"

export const PASSWORD = "Classora@123"
export const OWNER = "rahul@example.com"
export const STUDENT = "student2@demo.classora.in"
export const ADMIN = "admin@classora.in"

/** Password sign-in through the real form. */
export async function signIn(page: Page, url: string, email: string, until: RegExp) {
  await page.goto(url)
  await page.locator('input[type="email"], input[autocomplete="username"]').first().fill(email)
  await page.locator('input[type="password"]').first().fill(PASSWORD)
  await page.getByRole("button", { name: /sign in|log in|continue/i }).first().click()
  await page.waitForURL(until)
}

/** Fail on any uncaught error in the page. */
export function watchErrors(page: Page) {
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  return { assertNone: () => expect(errors, errors.join("\n")).toEqual([]) }
}

/** The page never scrolls sideways (phones). */
export async function expectNoSideScroll(page: Page) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  expect(over, "page scrolls sideways").toBeLessThanOrEqual(1)
}
