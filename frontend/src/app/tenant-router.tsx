/**
 * Slug-aware drop-ins for react-router's Link / NavLink / Navigate / useNavigate.
 *
 * Teacher sites live at /<slug>/… (classora.cygnatrix.com/sayanclasses, localhost:8443/sayanclasses).
 * Inside a /:slug route, absolute tenant paths are prefixed automatically:
 *   "/"            → "/sayanclasses"
 *   "/signup"      → "/sayanclasses/signup"
 *   "/app/fees"    → "/sayanclasses/app/fees"
 *   "/#courses"    → "/sayanclasses#courses"
 * Platform paths ("/platform/…", "/teacher-signup") and relative paths are left alone,
 * and outside a /:slug route nothing changes.
 *
 * On an institute's OWN domain (sayanj.me) its pages live at "/" (no slug in the URL):
 * the slug comes from DomainTenantContext and paths are not prefixed.
 */
import { createContext, forwardRef, useContext, type ComponentProps } from "react"
import {
  Link as RRLink,
  NavLink as RRNavLink,
  Navigate as RRNavigate,
  useNavigate as useRRNavigate,
  useParams,
  type NavigateOptions,
  type To,
} from "react-router"

const TENANT_SECTIONS = new Set(["", "login", "signup", "join", "app", "admin", "courses"])

/** Set on an institute's own domain: that institute's slug. */
export const DomainTenantContext = createContext<string | null>(null)

export function useTenantSlug(): string | undefined {
  const domainSlug = useContext(DomainTenantContext)
  const pathSlug = useParams().slug
  return domainSlug ?? pathSlug
}

/** URL prefix of the institute's pages: "/<slug>" on Classora, "" on its own domain. */
export function useTenantBase(): string {
  const domainSlug = useContext(DomainTenantContext)
  const slug = useTenantSlug()
  return domainSlug || !slug ? "" : `/${slug}`
}

export function tenantPath(slug: string | undefined, to: string): string {
  if (!slug || !to.startsWith("/")) return to
  if (to.startsWith("/#")) return `/${slug}${to.slice(1)}`
  const first = to.slice(1).split(/[/?#]/)[0]
  if (!TENANT_SECTIONS.has(first)) return to
  return to === "/" ? `/${slug}` : `/${slug}${to}`
}

function useResolve() {
  const onOwnDomain = useContext(DomainTenantContext) !== null
  const slug = useTenantSlug()
  return (to: To): To => (typeof to === "string" && !onOwnDomain ? tenantPath(slug, to) : to)
}

export const Link = forwardRef<HTMLAnchorElement, ComponentProps<typeof RRLink>>(function Link(
  { to, ...rest },
  ref,
) {
  const resolve = useResolve()
  return <RRLink ref={ref} to={resolve(to)} {...rest} />
})

export const NavLink = forwardRef<HTMLAnchorElement, ComponentProps<typeof RRNavLink>>(function NavLink(
  { to, end, ...rest },
  ref,
) {
  const resolve = useResolve()
  const resolved = resolve(to)
  // "/app" and "/admin" are section roots: match exactly, like before.
  const isRoot = typeof resolved === "string" && /\/(app|admin)$/.test(resolved)
  return <RRNavLink ref={ref} to={resolved} end={end ?? isRoot} {...rest} />
})

export function Navigate({ to, ...rest }: ComponentProps<typeof RRNavigate>) {
  const resolve = useResolve()
  return <RRNavigate to={resolve(to)} {...rest} />
}

export function useNavigate() {
  const navigate = useRRNavigate()
  const resolve = useResolve()
  return (to: To | number, options?: NavigateOptions) =>
    typeof to === "number" ? navigate(to) : navigate(resolve(to), options)
}
