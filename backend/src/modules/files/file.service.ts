/**
 * Uploaded files: saving, who may open them, signed links, and streaming.
 *
 * Who may open a file (checked on every link request):
 *   branding  → anyone (logos and website images are public by nature)
 *   material  → the institute's active team; active students who can see a material
 *               using it (their batch, or "all students"); parents of such students
 *   document  → the institute's active team only
 *
 * Opening works in two steps so a plain <a href> / <video> tag can be used without
 * putting the login token in a URL:
 *   1. POST /files/:id/link (logged in)  → permission check → short-lived signed URL
 *   2. GET  /files/:id/content?u&e&s     → signature check → stream (logged)
 */
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { promises as fs } from 'node:fs';
import type { Readable } from 'node:stream';
import type { FastifyRequest } from 'fastify';
import type { FilePurpose, Membership, StoredFile } from '@prisma/client';
import { env } from '../../config/env';
import { AppError, Errors } from '../../lib/errors';
import { prisma, type TenantDb } from '../../lib/prisma';
import { ALLOWED_TYPES, BRANDING_TYPES, allowedExtensions, detectType, safeFileName } from '../../lib/files/file-types';
import { absPath, exists, newStorageKey, openRead, removeFile, writeFileStream } from '../../lib/files/local-store';
import { downloadFromDrive } from '../../services/drive.service';

export const LINK_TTL_SEC = 30 * 60;
const signKey = createHmac('sha256', env.JWT_ACCESS_SECRET).update('file-links-v1').digest();
const sign = (fileId: string, userId: string, exp: number) => createHmac('sha256', signKey).update(`${fileId}.${userId}.${exp}`).digest('base64url');

// ── Saving ──────────────────────────────────────────────────────────────

/** Save one multipart upload for the current tenant. */
export async function saveUpload(req: FastifyRequest, purpose: FilePurpose): Promise<StoredFile> {
  const part = await req.file({ limits: { fileSize: env.MAX_UPLOAD_MB * 1048576, files: 1 } });
  if (!part) throw Errors.badRequest('Choose a file to upload');
  const allowed = purpose === 'branding' ? BRANDING_TYPES : ALLOWED_TYPES;
  const ext = part.filename.toLowerCase().split('.').pop() ?? '';
  if (!allowedExtensions(allowed).includes(ext)) {
    part.file.resume(); // drain
    throw new AppError(415, 'FILE_TYPE_NOT_ALLOWED', `This file type isn’t allowed. Use: ${allowedExtensions(allowed).join(', ')}`);
  }
  const id = randomUUID();
  const storageKey = newStorageKey(req.tenant!.id, id);
  const { size, sha256 } = await writeFileStream(storageKey, part.file as Readable, env.MAX_UPLOAD_MB * 1048576);
  if (part.file.truncated) {
    await removeFile(storageKey);
    throw new AppError(413, 'FILE_TOO_LARGE', `The file is larger than ${env.MAX_UPLOAD_MB} MB`);
  }
  // Check the real content, not just the name.
  const fh = await fs.open(absPath(storageKey), 'r');
  const head = Buffer.alloc(16);
  await fh.read(head, 0, 16, 0);
  await fh.close();
  const type = size > 0 ? detectType(part.filename, head, allowed) : null;
  if (!type) {
    await removeFile(storageKey);
    throw new AppError(415, 'FILE_CONTENT_MISMATCH', 'This file isn’t what its name says (or it is empty). Upload the original file.');
  }
  return req.db!.storedFile.create({
    data: {
      id,
      purpose,
      originalName: safeFileName(part.filename),
      mimeType: type.mime,
      sizeBytes: size,
      sha256,
      storageKey,
      createdByUserId: req.user!.id,
    } as never,
  });
}

// ── Access ──────────────────────────────────────────────────────────────

async function memberIn(db: TenantDb, tenantId: string, userId: string) {
  return db.membership.findUnique({ where: { tenantId_userId: { tenantId, userId } } });
}

/** Student membership ids this user may view in the tenant (self, or linked children). */
async function viewableStudents(db: TenantDb, m: Membership): Promise<string[]> {
  if (m.role === 'student') return [m.id];
  if (m.role !== 'parent') return [];
  const links = await prisma.guardianship.findMany({ where: { parentUserId: m.userId }, select: { studentUserId: true } });
  const kids = await db.membership.findMany({
    where: { userId: { in: links.map((l) => l.studentUserId) }, role: 'student', status: 'active' },
    select: { id: true },
  });
  return kids.map((k) => k.id);
}

export async function canOpen(db: TenantDb, tenantId: string, userId: string | null, file: StoredFile): Promise<boolean> {
  if (file.deletedAt) return false;
  if (file.purpose === 'branding') return true;
  if (!userId) return false;
  const m = await memberIn(db, tenantId, userId);
  if (!m || m.status !== 'active') return false;
  if (m.role === 'teacher' || m.role === 'staff') return true;
  if (file.purpose !== 'material') return false;
  const students = await viewableStudents(db, m);
  if (!students.length) return false;
  const batches = await db.batchStudent.findMany({ where: { membershipId: { in: students }, leftAt: null }, select: { batchId: true } });
  const visible = await db.material.count({
    where: { fileId: file.id, status: 'active', OR: [{ batchId: null }, { batchId: { in: batches.map((b) => b.batchId) } }] },
  });
  return visible > 0;
}

/** Relative URL, valid for LINK_TTL_SEC, bound to this user. */
export function signedPath(base: string, fileId: string, userId: string, download = false) {
  const e = Math.floor(Date.now() / 1000) + LINK_TTL_SEC;
  const q = new URLSearchParams({ u: userId, e: String(e), s: sign(fileId, userId, e), ...(download ? { dl: '1' } : {}) });
  return { url: `${base}/files/${fileId}/content?${q}`, expiresAt: new Date(e * 1000) };
}

export function verifySignature(fileId: string, q: { u?: string; e?: string; s?: string }) {
  const e = Number(q.e);
  if (!q.u || !q.s || !Number.isFinite(e) || e < Date.now() / 1000) return null;
  const want = Buffer.from(sign(fileId, q.u, e));
  const got = Buffer.from(q.s);
  return want.length === got.length && timingSafeEqual(want, got) ? q.u : null;
}

// ── Reading ─────────────────────────────────────────────────────────────

/** A readable stream of the file: from this server, or from Google Drive if the server copy was removed. */
export async function openFile(file: StoredFile, range?: { start: number; end: number }): Promise<Readable> {
  if (!file.localDeletedAt && (await exists(file.storageKey))) return openRead(file.storageKey, range);
  if (file.driveFileId && file.driveAccountId) return downloadFromDrive(file, range);
  throw new AppError(410, 'FILE_UNAVAILABLE', 'This file is no longer available. Ask your institute to upload it again.');
}

export const presentFile = (f: StoredFile) => ({
  id: f.id,
  purpose: f.purpose,
  name: f.originalName,
  mimeType: f.mimeType,
  sizeBytes: f.sizeBytes,
  createdAt: f.createdAt,
  inDrive: Boolean(f.driveSyncedAt),
  onServer: !f.localDeletedAt,
});
