/** Teacher-area data hooks backed by /api/v1/t/<slug>/admin/*. */
import { useCallback, useEffect, useState } from "react"
import { errorMessage } from "./api"
import { tenantApi } from "./tenant"
import { useTenantSlug } from "./tenant-router"

export interface Member {
  id: string
  role: "student" | "parent" | "teacher" | "staff"
  status: "pending" | "active" | "blocked" | "left"
  rollNo: string | null
  displayName: string | null
  createdAt: string
  joinedAt: string | null
  /** Unverified contact number typed at sign-up or by the institute. */
  contactPhone: string | null
  user: { id: string; name: string; phone: string | null; email: string | null; avatarUrl: string | null }
  batches: { id: string; name: string }[]
  /** What the student asked for when registering. */
  requestedBatch: { id: string; name: string } | null
  joinNote: string | null
}

interface Page<T> {
  items: T[]
  page: number
  limit: number
  total: number
  totalPages: number
}

const palette = ["#e7e4ff", "#ffe8d9", "#d8f2eb", "#f8e0ee", "#e1edfa"]
export const memberName = (m: Member) => m.displayName || m.user.name || m.user.email || m.user.phone || "Member"
/** Best way to reach someone: contact number, verified phone, else email. */
export const memberContact = (m: { contactPhone?: string | null; user: { phone?: string | null; email?: string | null } }) =>
  [m.contactPhone ?? m.user.phone, m.user.email].filter(Boolean).join(" · ")
export const memberInitials = (m: Member) =>
  memberName(m)
    .split(/\s+/)
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase()
export const memberColor = (m: Member) => palette[m.id.charCodeAt(0) % palette.length]

export function useMembers(
  query: { status?: string; role?: "student" | "parent"; search?: string; batchId?: string; page?: number; limit?: number },
  enabled = true,
) {
  const slug = useTenantSlug()!
  const [data, setData] = useState<Page<Member> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const qs = new URLSearchParams(
    Object.entries({ role: "student", page: 1, limit: 20, ...query })
      .filter(([, v]) => v !== undefined && v !== "")
      .map(([k, v]) => [k, String(v)]),
  ).toString()

  const reload = useCallback(async () => {
    if (!enabled) return setLoading(false)
    setLoading(true)
    try {
      setData(await tenantApi<Page<Member>>(slug, "GET", `/admin/students?${qs}`))
      setError(null)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setLoading(false)
    }
  }, [slug, qs, enabled])

  useEffect(() => {
    void reload()
  }, [reload])

  return { data, error, loading, reload }
}

/** approve → active (optionally into `batchIds`); reject → declined (status "left"). */
export function useReview() {
  const slug = useTenantSlug()!
  return (membershipId: string, approve: boolean, batchIds?: string[]) =>
    tenantApi<{ warning?: string }>(
      slug,
      "POST",
      `/admin/students/${membershipId}/${approve ? "approve" : "reject"}`,
      approve && batchIds ? { batchIds } : undefined,
    )
}
