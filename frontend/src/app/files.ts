/**
 * Uploading and opening files.
 *  - upload: multipart POST /files?purpose=… with progress (XMLHttpRequest, so the user
 *    sees a progress bar on slow connections).
 *  - open: ask the API for a short-lived signed link (permission-checked), then open it.
 */
import { useCallback } from "react"
import { ApiError, api, getAccessToken, refreshSession } from "./api"
import { useTenantSlug } from "./tenant-router"

export interface UploadedFile {
  id: string
  name: string
  mimeType: string
  sizeBytes: number
}

export const MAX_UPLOAD_MB = 50
export const ACCEPT_MATERIAL = ".pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.png,.jpg,.jpeg,.webp,.gif,.mp4,.m4v,.mp3,.m4a"
export const ACCEPT_IMAGES = ".png,.jpg,.jpeg,.webp,.gif"

export async function uploadFile(
  slug: string,
  file: File,
  purpose: "material" | "document" | "branding" | "question",
  onProgress?: (fraction: number) => void,
): Promise<{ file: UploadedFile; publicUrl?: string }> {
  try {
    return await sendUpload(slug, file, purpose, onProgress)
  } catch (e) {
    // The 15-minute access token ran out: refresh once and try again.
    if (e instanceof ApiError && e.code === "TOKEN_EXPIRED" && (await refreshSession())) return sendUpload(slug, file, purpose, onProgress)
    throw e
  }
}

function sendUpload(
  slug: string,
  file: File,
  purpose: "material" | "document" | "branding" | "question",
  onProgress?: (fraction: number) => void,
): Promise<{ file: UploadedFile; publicUrl?: string }> {
  if (file.size > MAX_UPLOAD_MB * 1048576) return Promise.reject(new Error(`The file is larger than ${MAX_UPLOAD_MB} MB.`))
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open("POST", `/api/v1/t/${slug}/files?purpose=${purpose}`)
    const token = getAccessToken()
    if (token) xhr.setRequestHeader("authorization", `Bearer ${token}`)
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total)
    xhr.onerror = () => reject(new ApiError(0, "NETWORK_ERROR", "Upload failed. Check your connection and try again."))
    xhr.onload = () => {
      const body = (() => {
        try {
          return JSON.parse(xhr.responseText)
        } catch {
          return null
        }
      })()
      if (xhr.status >= 200 && xhr.status < 300) resolve(body)
      else reject(new ApiError(xhr.status, body?.code ?? "UPLOAD_FAILED", body?.message ?? `Upload failed (${xhr.status})`))
    }
    const form = new FormData()
    form.append("file", file)
    xhr.send(form)
  })
}

/** Returns open(fileId, download?) that opens the file in a new tab (or downloads it). */
export function useOpenFile() {
  const slug = useTenantSlug()!
  return useCallback(
    async (fileId: string, download = false) => {
      // Open the tab first (inside the click) so pop-up blockers allow it, then point it at the file.
      const win = download ? null : window.open("about:blank", "_blank")
      try {
        const r = await api<{ url: string }>("POST", `/t/${slug}/files/${fileId}/link`, { download })
        if (win) win.location.href = r.url
        else window.location.href = r.url
      } catch (e) {
        win?.close()
        throw e
      }
    },
    [slug],
  )
}

export const fileSizeText = (b: number | null | undefined) =>
  b == null ? "" : b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`
