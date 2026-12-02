import type { SiteDoc } from "../site/types"
/**
 * Shared types + navigation. No sample data: teacher sites, portals and the
 * platform console all load real data from the API.
 */
export type Tenant = {
  slug: string
  domains: string[]
  name: string
  shortName: string
  /** Uploaded logo (public image URL), shown instead of the initials when set. */
  logoUrl?: string | null
  title: string
  subject: string
  color: string
  colorDark: string
  colorSoft: string
  phone: string
  location: string
  experience: string
  students: string
  /** The teacher's public batches (from GET /public/site). */
  courses?: Course[]
  bio?: string | null
  tagline?: string | null
  email?: string
  /** Older free-form website content (before the website builder). */
  site?: SiteContent
  /** Published website from the builder (null: not built yet, the starter site is shown). */
  doc?: SiteDoc | null
}

export type SiteContent = {
  experience?: string
  studentsTaught?: string
  hero?: { badge?: string; headline?: string }
  about?: { heading?: string; intro?: string; highlights?: { title: string; text: string }[] }
  results?: {
    heading?: string
    stats?: { value: string; label: string }[]
    testimonials?: { quote: string; name: string; role?: string }[]
  }
  contact?: { heading?: string; text?: string; whatsapp?: string }
}

export type Course = {
  id: string
  title: string
  board: string
  schedule: string
  fee: string
  seats: number | null
  color: string
  description?: string | null
}

/** Classora's own brand, used outside teacher sites (marketing, signup, platform). */
export const classoraBrand: Tenant = {
  slug: "",
  domains: [],
  name: "Classora",
  shortName: "CL",
  title: "Classora",
  subject: "",
  color: "#533afd",
  colorDark: "#4032c8",
  colorSoft: "#eeecff",
  phone: "",
  location: "",
  experience: "",
  students: "",
  courses: [],
}

export const appNav = [
  ["Dashboard", "/app", "LayoutDashboard"],
  ["Attendance", "/app/attendance", "CalendarCheck"],
  ["Fees", "/app/fees", "WalletCards"],
  ["Tests", "/app/tests", "ChartNoAxesCombined"],
  ["Online exams", "/app/exams", "FileQuestion"],
  ["Materials", "/app/materials", "LibraryBig"],
  ["Notices", "/app/notices", "Bell"],
  ["My teachers", "/app/teachers", "Users"],
  ["Profile", "/app/profile", "UserRound"],
] as const

export const adminNav = [
  ["Overview", "/admin", "LayoutDashboard"],
  ["Students", "/admin/students", "Users"],
  ["Batches", "/admin/batches", "Layers3"],
  ["Attendance", "/admin/attendance", "CalendarCheck"],
  ["Fees", "/admin/fees", "IndianRupee"],
  ["Tests", "/admin/tests", "ClipboardCheck"],
  ["Online exams", "/admin/exams", "FileQuestion"],
  ["Question bank", "/admin/question-bank", "Library"],
  ["Materials", "/admin/materials", "LibraryBig"],
  ["Notices", "/admin/notices", "Bell"],
  ["Team", "/admin/team", "UserCog"],
  ["Website", "/admin/website", "PanelsTopLeft"],
  ["Enquiries", "/admin/enquiries", "Inbox"],
  ["Settings", "/admin/settings", "Settings"],
] as const

/** Permission keys (same as the backend's src/lib/permissions.ts). */
export type Permission =
  | "students.view"
  | "students.manage"
  | "batches.manage"
  | "attendance.mark"
  | "fees.manage"
  | "tests.manage"
  | "materials.manage"
  | "notices.manage"
  | "questions.manage"
  | "exams.manage"

/**
 * Who sees each teacher-area page (menu + page gate). "owner" = institute owner only,
 * a list = any one of those permissions, [] = everyone on the team.
 * The server enforces the same rules; this only hides what would be refused.
 */
export const adminNavAccess: Record<string, Permission[] | "owner"> = {
  "/admin": [],
  "/admin/students": ["students.view", "students.manage"],
  "/admin/batches": ["students.view", "students.manage", "batches.manage", "attendance.mark"],
  "/admin/attendance": ["attendance.mark"],
  "/admin/fees": ["fees.manage"],
  "/admin/tests": ["tests.manage"],
  "/admin/exams": ["exams.manage"],
  "/admin/question-bank": ["questions.manage", "exams.manage"],
  "/admin/materials": ["materials.manage"],
  "/admin/notices": ["notices.manage"],
  "/admin/team": "owner",
  "/admin/website": "owner",
  "/admin/enquiries": ["students.view", "students.manage"],
  "/admin/settings": "owner",
}
