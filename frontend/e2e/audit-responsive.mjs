/**
 * Responsive audit: every page, every role, five widths. Reports pages that scroll
 * sideways (and the elements sticking out) and any JavaScript errors.
 *   node e2e/audit-responsive.mjs [baseUrl] [screenshotDir]
 */
import { chromium } from "@playwright/test"

const BASE = process.argv[2] || "http://localhost:4300"
const SHOTS = process.argv[3] || ""
const WIDTHS = [360, 390, 768, 1024, 1440]
const PW = "Classora@123"

const ROLES = {
  public: { login: null, paths: ["/", "/teacher-signup", "/platform/login", "/rahulsir", "/rahulsir/login", "/rahulsir/signup"] },
  owner: {
    login: { url: "/platform/login", email: "rahul@example.com", until: /\/rahulsir\/admin/ },
    paths: ["", "students", "batches", "attendance", "fees", "tests", "exams", "question-bank", "materials", "notices", "team", "website", "enquiries", "settings", "settings?tab=institute", "settings?tab=payments", "settings?tab=domain"].map((p) => `/rahulsir/admin${p ? `/${p}` : ""}`.replace("/admin/settings?", "/admin/settings?")),
  },
  student: {
    login: { url: "/rahulsir/login", email: "student2@demo.classora.in", until: /\/rahulsir\/app/ },
    paths: ["", "attendance", "fees", "tests", "exams", "materials", "notices", "profile", "teachers"].map((p) => `/rahulsir/app${p ? `/${p}` : ""}`),
  },
  platform: {
    login: { url: "/platform/login", email: "admin@classora.in", until: /\/platform\/(teachers|approvals)/ },
    paths: ["teachers", "approvals", "domains", "storage", "integrations", "subscriptions", "plans", "activity", "settings"].map((p) => `/platform/${p}`),
  },
}

async function signIn(page, l) {
  await page.goto(BASE + l.url)
  await page.locator('input[type="email"], input[autocomplete="username"]').first().fill(l.email)
  await page.locator('input[type="password"]').first().fill(PW)
  await page.getByRole("button", { name: /sign in|log in|continue/i }).first().click()
  await page.waitForURL(l.until, { timeout: 20000 })
}

const browser = await chromium.launch({ channel: "msedge" })
const problems = []
for (const [role, cfg] of Object.entries(ROLES)) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } })
  const page = await ctx.newPage()
  const errors = []
  page.on("pageerror", (e) => errors.push(e.message))
  if (cfg.login) await signIn(page, cfg.login)
  for (const path of cfg.paths) {
    for (const w of WIDTHS) {
      await page.setViewportSize({ width: w, height: w < 800 ? 844 : 900 })
      errors.length = 0
      await page.goto(BASE + path, { waitUntil: "networkidle" })
      await page.waitForTimeout(250)
      const r = await page.evaluate(() => {
        const vw = window.innerWidth
        const over = document.documentElement.scrollWidth - vw
        const culprits = []
        if (over > 1) {
          for (const el of document.querySelectorAll("body *")) {
            const b = el.getBoundingClientRect()
            if (b.width === 0 || b.right <= vw + 1) continue
            // Inside a horizontal scroller on purpose (tables): fine.
            let p = el.parentElement, scrolls = false
            while (p && p !== document.body) {
              const s = getComputedStyle(p)
              if (/(auto|scroll|hidden|clip)/.test(s.overflowX) && p.getBoundingClientRect().right <= vw + 1) { scrolls = true; break }
              p = p.parentElement
            }
            if (scrolls) continue
            const cls = typeof el.className === "string" ? el.className.split(" ").filter(Boolean).slice(0, 3).join(".") : ""
            culprits.push(`${el.tagName.toLowerCase()}${cls ? "." + cls : ""} (+${Math.round(b.right - vw)}px)`)
            if (culprits.length > 5) break
          }
        }
        return { over, culprits }
      })
      if (r.over > 1 || errors.length) {
        problems.push({ role, path, w, over: r.over, culprits: r.culprits, errors: [...errors] })
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/${role}${path.replace(/[/?=]/g, "_")}-${w}.png` })
      }
    }
  }
  await ctx.close()
}
await browser.close()
for (const p of problems) console.log(`${p.role} ${p.path} @${p.w}px  over=${p.over}px  ${p.culprits.join(", ")}${p.errors.length ? `  ERRORS: ${p.errors.join(" | ")}` : ""}`)
console.log(problems.length ? `${problems.length} problem(s)` : "no problems")
