/**
 * Maths and science in exam text.
 *
 *  - Write LaTeX between $…$ (inline) or $$…$$ (its own line): $\frac{a}{b}$, $x^2$, $\sqrt{2}$.
 *  - Chemistry with \ce: $\ce{H2SO4}$, $\ce{N2 + 3H2 <=> 2NH3}$.
 *  - A literal dollar sign is \$ .
 *
 * Rendered with KaTeX (trust off, so \href and friends do nothing); everything outside
 * the $…$ is plain text, never HTML. A formula with a mistake shows in red instead of breaking.
 */
import { Fragment, useMemo, type ReactNode } from "react"
import katex from "katex"
import "katex/contrib/mhchem"
import "katex/dist/katex.min.css"

type Part = { kind: "text"; value: string } | { kind: "math"; value: string; display: boolean }

/** Splits text into plain parts and $…$ / $$…$$ formulas. */
export function splitMath(input: string): Part[] {
  const parts: Part[] = []
  let text = ""
  let i = 0
  while (i < input.length) {
    if (input[i] === "\\" && input[i + 1] === "$") {
      text += "$"
      i += 2
      continue
    }
    if (input[i] === "$") {
      const display = input[i + 1] === "$"
      const open = display ? 2 : 1
      const close = input.indexOf(display ? "$$" : "$", i + open)
      if (close > i + open) {
        if (text) parts.push({ kind: "text", value: text })
        text = ""
        parts.push({ kind: "math", value: input.slice(i + open, close), display })
        i = close + open
        continue
      }
    }
    text += input[i]
    i++
  }
  if (text) parts.push({ kind: "text", value: text })
  return parts
}

export const hasMath = (s?: string | null) => Boolean(s && splitMath(s).some((p) => p.kind === "math"))

function renderFormula(tex: string, display: boolean) {
  return katex.renderToString(tex, { displayMode: display, throwOnError: false, trust: false, strict: "ignore", maxSize: 20, maxExpand: 500, output: "htmlAndMathml" })
}

/** Text with formulas. Plain text keeps its line breaks. */
export function MathText({ text, className, as: Tag = "span" }: { text?: string | null; className?: string; as?: "span" | "p" | "div" }) {
  const nodes = useMemo<ReactNode[]>(() => {
    if (!text) return []
    return splitMath(text).map((p, i) =>
      p.kind === "text" ? (
        <Fragment key={i}>{p.value}</Fragment>
      ) : (
        // KaTeX output with trust:false is safe markup (it escapes everything it is given).
        <span key={i} className={p.display ? "math-display" : "math-inline"} dangerouslySetInnerHTML={{ __html: renderFormula(p.value, p.display) }} />
      ),
    )
  }, [text])
  return <Tag className={`math-text${className ? ` ${className}` : ""}`}>{nodes}</Tag>
}

/** Buttons that insert common formulas, for teachers who don't know LaTeX. */
export const MATH_SNIPPETS: { label: string; title: string; insert: string; group: "maths" | "symbols" | "greek" | "chem" }[] = [
  { label: "a/b", title: "Fraction", insert: "$\\frac{a}{b}$", group: "maths" },
  { label: "x²", title: "Power", insert: "$x^{2}$", group: "maths" },
  { label: "xₙ", title: "Subscript", insert: "$x_{n}$", group: "maths" },
  { label: "√", title: "Square root", insert: "$\\sqrt{x}$", group: "maths" },
  { label: "ⁿ√", title: "nth root", insert: "$\\sqrt[n]{x}$", group: "maths" },
  { label: "∫", title: "Integral", insert: "$\\int_{a}^{b} f(x)\\,dx$", group: "maths" },
  { label: "Σ", title: "Sum", insert: "$\\sum_{i=1}^{n} i$", group: "maths" },
  { label: "lim", title: "Limit", insert: "$\\lim_{x \\to 0} f(x)$", group: "maths" },
  { label: "d/dx", title: "Derivative", insert: "$\\frac{dy}{dx}$", group: "maths" },
  { label: "( )", title: "Matrix", insert: "$\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}$", group: "maths" },
  { label: "|x|", title: "Absolute value", insert: "$\\lvert x \\rvert$", group: "maths" },
  { label: "→v", title: "Vector", insert: "$\\vec{v}$", group: "maths" },
  { label: "sin", title: "Trigonometry", insert: "$\\sin\\theta$", group: "maths" },
  { label: "log", title: "Logarithm", insert: "$\\log_{10} x$", group: "maths" },
  { label: "±", title: "Plus–minus", insert: "$\\pm$", group: "symbols" },
  { label: "×", title: "Times", insert: "$\\times$", group: "symbols" },
  { label: "÷", title: "Divide", insert: "$\\div$", group: "symbols" },
  { label: "≤", title: "Less or equal", insert: "$\\le$", group: "symbols" },
  { label: "≥", title: "Greater or equal", insert: "$\\ge$", group: "symbols" },
  { label: "≠", title: "Not equal", insert: "$\\ne$", group: "symbols" },
  { label: "≈", title: "Approximately", insert: "$\\approx$", group: "symbols" },
  { label: "∞", title: "Infinity", insert: "$\\infty$", group: "symbols" },
  { label: "°", title: "Degree", insert: "$^\\circ$", group: "symbols" },
  { label: "→", title: "Arrow", insert: "$\\rightarrow$", group: "symbols" },
  { label: "∝", title: "Proportional", insert: "$\\propto$", group: "symbols" },
  { label: "∈", title: "Belongs to", insert: "$\\in$", group: "symbols" },
  { label: "α", title: "alpha", insert: "$\\alpha$", group: "greek" },
  { label: "β", title: "beta", insert: "$\\beta$", group: "greek" },
  { label: "γ", title: "gamma", insert: "$\\gamma$", group: "greek" },
  { label: "Δ", title: "Delta", insert: "$\\Delta$", group: "greek" },
  { label: "θ", title: "theta", insert: "$\\theta$", group: "greek" },
  { label: "λ", title: "lambda", insert: "$\\lambda$", group: "greek" },
  { label: "μ", title: "mu", insert: "$\\mu$", group: "greek" },
  { label: "π", title: "pi", insert: "$\\pi$", group: "greek" },
  { label: "σ", title: "sigma", insert: "$\\sigma$", group: "greek" },
  { label: "ω", title: "omega", insert: "$\\omega$", group: "greek" },
  { label: "Ω", title: "Omega", insert: "$\\Omega$", group: "greek" },
  { label: "H₂O", title: "Chemical formula", insert: "$\\ce{H2O}$", group: "chem" },
  { label: "⇌", title: "Equilibrium reaction", insert: "$\\ce{N2 + 3H2 <=> 2NH3}$", group: "chem" },
  { label: "→", title: "Reaction", insert: "$\\ce{CH4 + 2O2 -> CO2 + 2H2O}$", group: "chem" },
  { label: "SO₄²⁻", title: "Ion", insert: "$\\ce{SO4^2-}$", group: "chem" },
  { label: "¹⁴C", title: "Isotope", insert: "$\\ce{^{14}_{6}C}$", group: "chem" },
]

/** Insert a snippet at the cursor of a text field and keep the cursor after it. */
export function insertAtCursor(el: HTMLInputElement | HTMLTextAreaElement | null, value: string, current: string, snippet: string): { next: string; caret: number } {
  const start = el?.selectionStart ?? current.length
  const end = el?.selectionEnd ?? current.length
  const next = value.slice(0, start) + snippet + value.slice(end)
  return { next, caret: start + snippet.length }
}
