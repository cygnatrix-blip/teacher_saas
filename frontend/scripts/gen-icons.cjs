/**
 * Regenerates src/app/icons.ts: every lucide icon whose name appears as a string
 * (Icon name="…", icon: "…") or as Icons.X anywhere in src/. Run after adding icons:
 *   node scripts/gen-icons.cjs
 */
const fs = require("fs")
const path = require("path")
const lucide = require("lucide-react")

const names = new Set()
function walk(dir) {
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f)
    if (fs.statSync(p).isDirectory()) walk(p)
    else if (/\.tsx?$/.test(f) && !p.endsWith(path.join("app", "icons.ts"))) {
      const s = fs.readFileSync(p, "utf8")
      for (const m of s.matchAll(/["'`]([A-Z][A-Za-z0-9]+)["'`]/g)) names.add(m[1])
      for (const m of s.matchAll(/Icons\.([A-Z][A-Za-z0-9]+)/g)) names.add(m[1])
    }
  }
}
walk(path.join(__dirname, "..", "src"))
names.add("Circle") // fallback for unknown names
const used = [...names].filter((n) => n in lucide && typeof lucide[n] === "object" && n !== "Icon" && !n.endsWith("Icon")).sort()
const out =
  "/**\n * The icons the app uses, by name (Icon name=\"…\"). Generated from the source:\n *   node scripts/gen-icons.cjs\n * Importing only these keeps ~900 KB of unused icons out of every page.\n */\nexport {\n" +
  used.map((n) => `  ${n},`).join("\n") +
  '\n} from "lucide-react"\n'
fs.writeFileSync(path.join(__dirname, "..", "src", "app", "icons.ts"), out)
console.log(`${used.length} icons`)
