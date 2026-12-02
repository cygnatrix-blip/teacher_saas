/** Fresh demo data before every run: migrate + seed the e2e database (never the dev one). */
import { execSync } from "node:child_process"
import path from "node:path"
import { E2E_DATABASE_URL } from "../playwright.config"

export default function globalSetup() {
  if (!/classora_e2e|_e2e\b|e2e/.test(E2E_DATABASE_URL)) {
    throw new Error(`Refusing to seed ${E2E_DATABASE_URL}: the e2e database name must contain "e2e" (seeding wipes it).`)
  }
  const backend = path.resolve(process.cwd(), "..", "backend") // run from frontend/
  const env = { ...process.env, DATABASE_URL: E2E_DATABASE_URL }
  execSync("npx prisma migrate deploy", { cwd: backend, env, stdio: "inherit" })
  execSync("npx tsx prisma/seed.ts", { cwd: backend, env, stdio: "pipe" })
}
