/**
 * "Open" for a study material: external links open directly; uploaded files are
 * opened through a short-lived, permission-checked link (see files.ts).
 */
import { useState, type ReactNode } from "react"
import { errorMessage } from "./api"
import { useOpenFile } from "./files"
import { useApp } from "./ui"

export interface MaterialLike {
  title: string
  type: string
  fileUrl: string | null
  fileId?: string | null
}

export function OpenMaterial({ m, className, children, ariaLabel }: { m: MaterialLike; className?: string; children: ReactNode; ariaLabel?: string }) {
  const open = useOpenFile()
  const { toast } = useApp()
  const [busy, setBusy] = useState(false)
  if (!m.fileId) {
    return (
      <a className={className} href={m.fileUrl ?? "#"} target="_blank" rel="noreferrer noopener" aria-label={ariaLabel}>
        {children}
      </a>
    )
  }
  return (
    <button
      type="button"
      className={className}
      aria-label={ariaLabel}
      aria-busy={busy || undefined}
      disabled={busy}
      onClick={async () => {
        setBusy(true)
        try {
          await open(m.fileId!)
        } catch (e) {
          toast(errorMessage(e))
        } finally {
          setBusy(false)
        }
      }}
    >
      {children}
    </button>
  )
}
