import { useEffect, useMemo, useState } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { RouterProvider } from "react-router"
import { APP_HOST, APP_URL, ApiError, api, errorMessage } from "./api"
import { createDomainRouter, createMainRouter } from "./routes"

const queryClient = new QueryClient()

/**
 * Classora's own hosts show the marketing site and /<slug> pages. Any other host is an
 * institute's own domain (sayanj.me), which shows only that institute's site at "/".
 * Local hosts and bare IPs (dev, LAN testing) count as Classora's own.
 */
function isOwnDomain(hostname: string) {
  const h = hostname.toLowerCase()
  if (h === APP_HOST || h === `www.${APP_HOST}`) return false
  if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(h) || /^[\d.]+$/.test(h) || h.includes(":")) return false
  return true
}

type DomainState =
  | { kind: "main" }
  | { kind: "loading" }
  | { kind: "tenant"; slug: string }
  | { kind: "not-connected" }
  | { kind: "error"; message: string }

export default function App() {
  const ownDomain = isOwnDomain(window.location.hostname)
  const [state, setState] = useState<DomainState>(ownDomain ? { kind: "loading" } : { kind: "main" })

  useEffect(() => {
    if (!ownDomain) return
    // No slug in the path: the server finds the institute from this domain name.
    api<{ tenant: { slug: string } }>("GET", "/public/site")
      .then((site) => setState({ kind: "tenant", slug: site.tenant.slug }))
      .catch((e) => {
        const unknown = e instanceof ApiError && (e.code === "TENANT_REQUIRED" || e.status === 404)
        setState(unknown ? { kind: "not-connected" } : { kind: "error", message: errorMessage(e) })
      })
  }, [ownDomain])

  const router = useMemo(
    () => (state.kind === "main" ? createMainRouter() : state.kind === "tenant" ? createDomainRouter(state.slug) : null),
    [state],
  )

  if (!router) return <DomainScreen state={state} />
  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
}

/** Shown on an institute's domain while loading, or when the domain isn't connected (yet). */
function DomainScreen({ state }: { state: DomainState }) {
  const host = window.location.hostname
  useEffect(() => {
    document.title = state.kind === "loading" ? host : `${host} · Classora`
  }, [host, state.kind])
  if (state.kind === "loading") {
    return (
      <div className="guard-screen">
        <div className="guard-card">
          <p>Loading…</p>
        </div>
      </div>
    )
  }
  const notConnected = state.kind === "not-connected"
  return (
    <main className="not-found">
      <strong>{notConnected ? "Almost there" : "Oops"}</strong>
      <h1>{notConnected ? `${host} isn’t connected yet.` : "We couldn’t load this site."}</h1>
      <p>
        {notConnected
          ? "This domain points to Classora, but its setup isn’t finished. If it’s yours, open Website → Domain in your Classora dashboard to see what’s left."
          : state.kind === "error"
            ? state.message
            : ""}
      </p>
      {notConnected ? (
        <a href={APP_URL} className="btn btn-primary">
          Go to Classora
        </a>
      ) : (
        <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
          Try again
        </button>
      )}
    </main>
  )
}
