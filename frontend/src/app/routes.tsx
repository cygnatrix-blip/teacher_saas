import { useEffect, type ComponentType } from "react"
import { Navigate, createBrowserRouter, type RouteObject } from "react-router"
import { APP_URL } from "./api"
import { DomainTenantContext } from "./tenant-router"
import {
  AdminLayout,
  AppLayout,
  AppProvider,
  PlatformLayout,
  RequireRole,
  RouteError,
} from "./ui"
import { TenantRoute } from "./tenant"
import {
  AuthPage,
  CoursePage,
  JoinPage,
  NotFound,
} from "./pages-public"
import { ClassoraLanding } from "./pages-landing"
import { InstituteChrome, InstituteSite } from "../site/live"

// Each area loads when first opened, so the public site and sign-in stay small.
const studentArea = () => import("./pages-app")
const adminArea = () => import("./pages-admin")
const platformArea = () => import("./pages-platform")
const platformOps = () => import("./pages-platform-ops")
const examsArea = () => import("./pages-exams")
const teamArea = () => import("./pages-team")
const siteEditor = () => import("../site/editor")
const enquiriesArea = () => import("./pages-enquiries")
const saasArea = () => import("./pages-saas")
type Loader = () => Promise<Record<string, unknown>>
const lazyPage = (load: Loader, name: string) => ({
  lazy: async () => ({ Component: (await load())[name] as ComponentType }),
})

/**
 * URL map
 *   /                         Classora marketing site
 *   /teacher-signup           teacher registration (→ pending, platform approves)
 *   /login                    → /platform/login
 *   /platform/login           super admin, institute owners, teachers and staff (NOT students)
 *   /platform/*               super admin console
 *   /:slug                    teacher's landing page   (e.g. /sayanclasses)
 *   /:slug/login | /signup    teacher + students sign in / students register
 *   /:slug/app/*              student area
 *   /:slug/app/exams/:id/take full-screen online exam (students only)
 *   /:slug/admin/*            teacher area
 * Static segments always win over /:slug, and the backend reserves them as slugs.
 */
export const createMainRouter = () =>
  createBrowserRouter([
  {
    Component: AppProvider,
    ErrorBoundary: RouteError,
    children: [
      { index: true, Component: ClassoraLanding },
      { path: "teacher-signup", ...lazyPage(saasArea, "TeacherSignupPage") },
      // Owners, teachers and staff sign in at /platform/login; students use their institute's page.
      { path: "login", element: <Navigate replace to="/platform/login" /> },
      { path: "signup", element: <Navigate replace to="/login" /> },
      { path: "platform/login", element: <AuthPage platform /> },
      {
        element: <RequireRole roles={["platform"]} />,
        children: [
          {
            path: "platform",
            Component: PlatformLayout,
            children: [
              { index: true, element: <Navigate replace to="/platform/teachers" /> },
              { path: "teachers", ...lazyPage(platformArea, "PlatformTeachers") },
              { path: "approvals", ...lazyPage(platformArea, "PlatformApprovals") },
              { path: "domains", ...lazyPage(platformOps, "PlatformDomains") },
              { path: "storage", ...lazyPage(platformOps, "PlatformStorage") },
              { path: "integrations", ...lazyPage(platformOps, "PlatformIntegrations") },
              { path: "subscriptions", ...lazyPage(platformArea, "PlatformSubscriptions") },
              { path: "plans", ...lazyPage(platformArea, "PlatformPlans") },
              { path: "activity", ...lazyPage(platformArea, "PlatformActivity") },
              { path: "settings", ...lazyPage(platformArea, "PlatformSettings") },
            ],
          },
        ],
      },

      // ── A teacher's site ──────────────────────────────────────────────
      { path: ":slug", Component: TenantRoute, children: tenantPages() },
      { path: "*", Component: NotFound },
    ],
  },
])

/**
 * An institute's own domain (sayanj.me): the same pages at "/" instead of "/<slug>".
 * Classora's own pages (sign-up, console) live only on the main site.
 */
export const createDomainRouter = (slug: string) =>
  createBrowserRouter([
    {
      Component: AppProvider,
      ErrorBoundary: RouteError,
      children: [
        { path: "platform/*", Component: ToMainSite },
        { path: "teacher-signup", Component: ToMainSite },
        {
          path: "/",
          element: (
            <DomainTenantContext.Provider value={slug}>
              <TenantRoute />
            </DomainTenantContext.Provider>
          ),
          children: tenantPages(),
        },
      ],
    },
  ])

/** Sends Classora's own pages back to the main site, e.g. sayanj.me/platform/login. */
function ToMainSite() {
  useEffect(() => {
    window.location.replace(`${APP_URL}${window.location.pathname}${window.location.search}`)
  }, [])
  return null
}

/** Every page of a teacher's site, relative to its root. */
function tenantPages(): RouteObject[] {
  return [
          // The institute's website (built in Admin → Website).
          { index: true, Component: InstituteSite },
          { path: "courses/:id", element: <InstituteChrome><CoursePage /></InstituteChrome> },
          { path: "login", Component: AuthPage },
          { path: "signup", element: <AuthPage signup /> },
          { path: "join", Component: JoinPage },
          {
            element: <RequireRole roles={["student"]} />,
            children: [
              {
                path: "app",
                Component: AppLayout,
                children: [
                  { index: true, ...lazyPage(studentArea, "StudentDashboard") },
                  { path: "teachers", ...lazyPage(studentArea, "TeachersPage") },
                  { path: "attendance", ...lazyPage(studentArea, "AttendancePage") },
                  { path: "fees", ...lazyPage(studentArea, "FeesPage") },
                  { path: "tests", ...lazyPage(studentArea, "TestsPage") },
                  { path: "exams", ...lazyPage(examsArea, "ExamsPage") },
                  { path: "exams/:id/result", ...lazyPage(examsArea, "ExamResultPage") },
                  { path: "materials", ...lazyPage(studentArea, "MaterialsPage") },
                  { path: "notices", ...lazyPage(studentArea, "NoticesPage") },
                  { path: "profile", ...lazyPage(studentArea, "ProfilePage") },
                ],
              },
            ],
          },
          // Taking an exam: full screen, without the portal sidebar.
          {
            element: <RequireRole roles={["student"]} />,
            children: [{ path: "app/exams/:id/take", ...lazyPage(examsArea, "ExamTakePage") }],
          },
          {
            element: <RequireRole roles={["teacher"]} />,
            children: [
              {
                path: "admin",
                Component: AdminLayout,
                children: [
                  { index: true, ...lazyPage(adminArea, "AdminDashboard") },
                  { path: "students", ...lazyPage(adminArea, "AdminStudents") },
                  { path: "students/:id", ...lazyPage(adminArea, "StudentProfileAdmin") },
                  { path: "batches", ...lazyPage(adminArea, "AdminBatches") },
                  { path: "batches/:id", ...lazyPage(adminArea, "BatchDetail") },
                  { path: "attendance", ...lazyPage(adminArea, "AdminAttendance") },
                  { path: "fees", ...lazyPage(adminArea, "AdminFees") },
                  { path: "tests", ...lazyPage(adminArea, "AdminTests") },
                  { path: "exams", ...lazyPage(examsArea, "AdminExams") },
                  { path: "exams/:id", ...lazyPage(examsArea, "AdminExamDetail") },
                  { path: "question-bank", ...lazyPage(examsArea, "AdminQuestionBank") },
                  { path: "team", ...lazyPage(teamArea, "AdminTeam") },
                  { path: "materials", ...lazyPage(adminArea, "AdminMaterials") },
                  { path: "notices", ...lazyPage(adminArea, "AdminNotices") },
                  { path: "website", ...lazyPage(siteEditor, "WebsiteBuilder") },
                  { path: "enquiries", ...lazyPage(enquiriesArea, "AdminEnquiries") },
                  { path: "settings", ...lazyPage(adminArea, "AdminSettings") },
                ],
              },
            ],
          },
    // Custom website pages (/about-us). Static paths above always win.
    { path: ":page", Component: InstituteSite },
    { path: "*", Component: NotFound },
  ]
}
