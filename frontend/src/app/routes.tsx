import { Navigate, createBrowserRouter } from "react-router"
import {
  AdminLayout,
  AppLayout,
  AppProvider,
  PlatformLayout,
  PublicLayout,
  RequireRole,
  RouteError,
} from "./ui"
import { TenantRoute } from "./tenant"
import {
  AuthPage,
  CoursePage,
  JoinPage,
  LandingPage,
  NotFound,
} from "./pages-public"
import {
  AttendancePage,
  FeesPage,
  MaterialsPage,
  NoticesPage,
  ProfilePage,
  StudentDashboard,
  TeachersPage,
  TestsPage,
} from "./pages-app"
import {
  AdminAttendance,
  AdminBatches,
  AdminDashboard,
  AdminFees,
  AdminMaterials,
  AdminNotices,
  AdminSettings,
  AdminStudents,
  AdminTests,
  AdminWebsite,
  BatchDetail,
  StudentProfileAdmin,
} from "./pages-admin"
import {
  PlatformActivity,
  PlatformApprovals,
  PlatformPlans,
  PlatformSettings,
  PlatformSubscriptions,
  PlatformTeachers,
} from "./pages-platform"
import { TeacherPlatformLanding, TeacherSignupPage } from "./pages-saas"
import { PlatformDomains, PlatformIntegrations, PlatformStorage } from "./pages-platform-ops"
import { AdminExamDetail, AdminExams, AdminQuestionBank, ExamResultPage, ExamTakePage, ExamsPage } from "./pages-exams"
import { AdminTeam } from "./pages-team"

/**
 * URL map
 *   /                         Classora marketing site
 *   /teacher-signup           teacher registration (→ pending, platform approves)
 *   /login                    → /platform/login
 *   /platform/login           super admin, institute owners, teachers and staff (NOT students)
 *   /platform/*               super admin console
 *   /:slug                    teacher's landing page   (e.g. /sayanclasses)
 *   /:slug/login | /signup    teacher + students sign in / students register
 *   /:slug/app/*              student & parent area
 *   /:slug/app/exams/:id/take full-screen online exam (students only)
 *   /:slug/admin/*            teacher area
 * Static segments always win over /:slug, and the backend reserves them as slugs.
 */
export const router = createBrowserRouter([
  {
    Component: AppProvider,
    ErrorBoundary: RouteError,
    children: [
      { index: true, Component: TeacherPlatformLanding },
      { path: "teacher-signup", Component: TeacherSignupPage },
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
              { path: "teachers", Component: PlatformTeachers },
              { path: "approvals", Component: PlatformApprovals },
              { path: "domains", Component: PlatformDomains },
              { path: "storage", Component: PlatformStorage },
              { path: "integrations", Component: PlatformIntegrations },
              { path: "subscriptions", Component: PlatformSubscriptions },
              { path: "plans", Component: PlatformPlans },
              { path: "activity", Component: PlatformActivity },
              { path: "settings", Component: PlatformSettings },
            ],
          },
        ],
      },

      // ── A teacher's site ──────────────────────────────────────────────
      {
        path: ":slug",
        Component: TenantRoute,
        children: [
          {
            Component: PublicLayout,
            children: [
              { index: true, Component: LandingPage },
              { path: "courses/:id", Component: CoursePage },
            ],
          },
          { path: "login", Component: AuthPage },
          { path: "signup", element: <AuthPage signup /> },
          { path: "join", Component: JoinPage },
          {
            element: <RequireRole roles={["student", "parent"]} />,
            children: [
              {
                path: "app",
                Component: AppLayout,
                children: [
                  { index: true, Component: StudentDashboard },
                  { path: "teachers", Component: TeachersPage },
                  { path: "attendance", Component: AttendancePage },
                  { path: "fees", Component: FeesPage },
                  { path: "tests", Component: TestsPage },
                  { path: "exams", Component: ExamsPage },
                  { path: "exams/:id/result", Component: ExamResultPage },
                  { path: "materials", Component: MaterialsPage },
                  { path: "notices", Component: NoticesPage },
                  { path: "profile", Component: ProfilePage },
                ],
              },
            ],
          },
          // Taking an exam: full screen, without the portal sidebar.
          {
            element: <RequireRole roles={["student"]} />,
            children: [{ path: "app/exams/:id/take", Component: ExamTakePage }],
          },
          {
            element: <RequireRole roles={["teacher"]} />,
            children: [
              {
                path: "admin",
                Component: AdminLayout,
                children: [
                  { index: true, Component: AdminDashboard },
                  { path: "students", Component: AdminStudents },
                  { path: "students/:id", Component: StudentProfileAdmin },
                  { path: "batches", Component: AdminBatches },
                  { path: "batches/:id", Component: BatchDetail },
                  { path: "attendance", Component: AdminAttendance },
                  { path: "fees", Component: AdminFees },
                  { path: "tests", Component: AdminTests },
                  { path: "exams", Component: AdminExams },
                  { path: "exams/:id", Component: AdminExamDetail },
                  { path: "question-bank", Component: AdminQuestionBank },
                  { path: "team", Component: AdminTeam },
                  { path: "materials", Component: AdminMaterials },
                  { path: "notices", Component: AdminNotices },
                  { path: "website", Component: AdminWebsite },
                  { path: "settings", Component: AdminSettings },
                ],
              },
            ],
          },
          { path: "*", Component: NotFound },
        ],
      },
      { path: "*", Component: NotFound },
    ],
  },
])
