/**
 * Install as an app (PWA).
 *  - Android / Chrome / Edge: the browser's install prompt, shown from our "Install app" button.
 *  - iPhone / iPad (Safari has no prompt): short "Share → Add to Home Screen" steps.
 *  - Already installed (opened as an app): the button hides.
 * Each institute gets its own app (name, colour, icon) via its own manifest.
 */
import { useEffect, useState, useSyncExternalStore } from "react"
import { Icon } from "./ui"

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>
}

let deferred: InstallPromptEvent | null = null
let installed = false
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())

/** Call once at start-up: registers the service worker and catches the install prompt. */
export function setupPwa() {
  if (typeof window === "undefined") return
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault() // we show our own button instead of the mini-infobar
    deferred = e as InstallPromptEvent
    emit()
  })
  window.addEventListener("appinstalled", () => {
    installed = true
    deferred = null
    emit()
  })
  if ("serviceWorker" in navigator && import.meta.env.PROD) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => undefined)
    })
  }
}

const standalone = () =>
  typeof window !== "undefined" && (window.matchMedia?.("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true)
const isIos = () => typeof navigator !== "undefined" && /iphone|ipad|ipod/i.test(navigator.userAgent) && !/crios|fxios|edgios/i.test(navigator.userAgent)

function usePwa() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => `${Boolean(deferred)}|${installed}`,
  )
}

/** Point the page at an institute's own app manifest (name, icon, colour, start page). */
export function useAppManifest(href: string | null, themeColor?: string) {
  useEffect(() => {
    if (!href) return
    const link = document.querySelector('link[rel="manifest"]') as HTMLLinkElement | null
    const meta = document.querySelector('meta[name="theme-color"]') as HTMLMetaElement | null
    const prev = { href: link?.getAttribute("href"), color: meta?.content }
    if (link) link.href = href
    if (meta && themeColor) meta.content = themeColor
    return () => {
      if (link && prev.href) link.setAttribute("href", prev.href)
      if (meta && prev.color) meta.content = prev.color
    }
  }, [href, themeColor])
}

/** "Install app" button. Renders nothing when the app is already installed or can't be installed here. */
export function InstallAppButton({ className = "", label = "Install app", compact }: { className?: string; label?: string; compact?: boolean }) {
  usePwa()
  const [iosHelp, setIosHelp] = useState(false)
  if (installed || standalone()) return null
  const ios = isIos()
  if (!deferred && !ios) return null
  return (
    <>
      <button
        type="button"
        className={`install-app ${className}`}
        onClick={async () => {
          if (deferred) {
            const e = deferred
            await e.prompt()
            const { outcome } = await e.userChoice.catch(() => ({ outcome: "dismissed" as const }))
            if (outcome === "accepted") installed = true
            deferred = null
            emit()
          } else setIosHelp(true)
        }}
      >
        <Icon name="Download" size={16} />
        {!compact && <span>{label}</span>}
      </button>
      {iosHelp && (
        <div className="install-help-backdrop" onClick={() => setIosHelp(false)}>
          <div className="install-help" role="dialog" aria-modal="true" aria-labelledby="install-help-title" onClick={(e) => e.stopPropagation()}>
            <h2 id="install-help-title">Install on iPhone or iPad</h2>
            <ol>
              <li>
                Tap the <strong>Share</strong> button <Icon name="Share" size={15} /> at the bottom (or top) of Safari.
              </li>
              <li>
                Choose <strong>Add to Home Screen</strong> <Icon name="SquarePlus" size={15} />.
              </li>
              <li>
                Tap <strong>Add</strong>. The app opens from your home screen like any other app.
              </li>
            </ol>
            <button type="button" className="btn btn-primary" onClick={() => setIosHelp(false)}>
              Got it
            </button>
          </div>
        </div>
      )}
    </>
  )
}
