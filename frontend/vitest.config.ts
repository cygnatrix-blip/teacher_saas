import { defineConfig } from "vitest/config"
import react from "@vitejs/plugin-react"

/** Unit tests (jsdom). Browser tests live in e2e/ and run with Playwright. */
export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
    css: false,
    restoreMocks: true,
    setupFiles: ["src/test-setup.ts"],
  },
})
