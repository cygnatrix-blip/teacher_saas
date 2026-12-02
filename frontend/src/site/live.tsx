/**
 * The institute's public website: home page, custom pages (/<slug>/<page>), and the
 * site's header and footer around other public pages (batch details).
 */
import { useEffect, useMemo, type ReactNode } from "react"
import { useParams } from "react-router"
import { useApp } from "../app/ui"
import { useTenantBase, useTenantSlug } from "../app/tenant-router"
import type { Tenant } from "../app/data"
import { defaultSiteDoc } from "./defaults"
import { SiteView, type SiteContext } from "./render"
import type { SiteDoc, SitePage } from "./types"

/** The published website, or the starter website when the owner hasn't built one yet. */
export function useSiteDoc(tenant: Tenant): SiteDoc {
  return useMemo(() => tenant.doc ?? defaultSiteDoc(tenant), [tenant])
}

function setMeta(name: string, content: string) {
  let el = document.querySelector(`meta[name="${name}"]`) as HTMLMetaElement | null
  if (!el) {
    el = document.createElement("meta")
    el.name = name
    document.head.appendChild(el)
  }
  el.content = content
}

/** Browser tab title, description and favicon follow the website settings. */
function useHead(doc: SiteDoc, page: SitePage | undefined, fallbackName: string) {
  useEffect(() => {
    const brand = doc.theme.brandName || fallbackName
    document.title = page && page.slug ? `${page.title} · ${brand}` : brand
    setMeta("description", page?.description || doc.footer.about || brand)
    const href = doc.theme.faviconUrl || doc.theme.logoUrl || "/favicon.svg"
    let icon = document.querySelector('link[rel="icon"]') as HTMLLinkElement | null
    if (!icon) {
      icon = document.createElement("link")
      icon.rel = "icon"
      document.head.appendChild(icon)
    }
    icon.href = href
  }, [doc, page, fallbackName])
}

function useCtx(tenant: Tenant): SiteContext {
  const base = useTenantBase()
  const slug = useTenantSlug() ?? tenant.slug
  return { base, slug, instituteName: tenant.title, batches: tenant.courses ?? [], mode: "live" }
}

/** "/" and "/<page>" of the institute's site. */
export function InstituteSite() {
  const { tenant } = useApp()
  const { page: pageSlug = "" } = useParams()
  const doc = useSiteDoc(tenant)
  const ctx = useCtx(tenant)
  const page = doc.pages.find((p) => p.slug === pageSlug.toLowerCase())
  useHead(doc, page, tenant.title)
  useEffect(() => {
    if (!window.location.hash) window.scrollTo(0, 0)
  }, [pageSlug])
  if (!page) return <SiteNotFound doc={doc} ctx={ctx} />
  return <SiteView doc={doc} page={page} ctx={ctx} />
}

/** Another public page (e.g. a batch's details) inside the site's header and footer. */
export function InstituteChrome({ children }: { children: ReactNode }) {
  const { tenant } = useApp()
  const doc = useSiteDoc(tenant)
  const ctx = useCtx(tenant)
  useHead(doc, undefined, tenant.title)
  const page: SitePage = { id: "__inner", title: "", slug: "__inner", sections: [] }
  return (
    <SiteView doc={doc} page={page} ctx={ctx}>
      {children}
    </SiteView>
  )
}

function SiteNotFound({ doc, ctx }: { doc: SiteDoc; ctx: SiteContext }) {
  const page: SitePage = { id: "__404", title: "", slug: "__404", sections: [] }
  return (
    <SiteView doc={doc} page={page} ctx={ctx}>
      <div className="site-page-title">
        <div className="academy-container">
          <h1>Page not found</h1>
          <p className="site-notfound-text">This page doesn’t exist. Use the menu above to find what you’re looking for.</p>
        </div>
      </div>
    </SiteView>
  )
}
