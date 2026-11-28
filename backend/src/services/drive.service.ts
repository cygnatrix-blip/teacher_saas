/**
 * Google Drive storage for institutes.
 *
 *  - An institute owner connects one or more Google accounts (OAuth, scope
 *    `drive.file`: Classora can only see files it created, nothing else in their Drive).
 *  - The `drive:sync` job copies new uploads to the connected account with the most
 *    free space, into a "Classora – <institute>" folder.
 *  - Server copies are kept until a super admin records the institute's agreement
 *    (TenantStorageSettings.keepServerCopy = false); then copies already safe in
 *    Drive are removed from the server, and files are served from Drive.
 *  - "Bring files back" (restoreRequested) downloads Drive-only files to the server.
 *
 * Google is called with plain HTTPS (no SDK). `setGoogleFetch` lets tests replace it.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Readable } from 'node:stream';
import type { DriveAccount, StoredFile } from '@prisma/client';
import { env } from '../config/env';
import { AppError } from '../lib/errors';
import { prisma } from '../lib/prisma';
import { decryptSecret, encryptSecret } from '../lib/secret-box';
import { SETTING_KEYS, getSetting } from '../lib/platform-settings';
import { exists, openRead, removeFile, writeFileBuffer } from '../lib/files/local-store';

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const MAX_SYNC_ATTEMPTS = 5;

let gfetch: typeof fetch = (...a) => fetch(...a);
/** Tests only: route Google calls to a fake. */
export const setGoogleFetch = (f: typeof fetch) => {
  gfetch = f;
};

export const driveRedirectUri = () => `${env.APP_URL}/api/v1/integrations/google-drive/callback`;

export async function googleConfig() {
  const [clientId, clientSecret] = await Promise.all([getSetting(SETTING_KEYS.googleClientId), getSetting(SETTING_KEYS.googleClientSecret)]);
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

// ── OAuth state: signed, short-lived, bound to tenant + user ─────────────
const stateKey = createHmac('sha256', env.JWT_ACCESS_SECRET).update('drive-oauth-state-v1').digest();

export function makeState(tenantId: string, userId: string, slug: string) {
  const body = Buffer.from(JSON.stringify({ t: tenantId, u: userId, s: slug, n: randomBytes(8).toString('hex'), e: Date.now() + 15 * 60_000 })).toString('base64url');
  return `${body}.${createHmac('sha256', stateKey).update(body).digest('base64url')}`;
}

export function readState(state: string): { t: string; u: string; s: string } | null {
  const [body, sig] = state.split('.');
  if (!body || !sig) return null;
  const want = Buffer.from(createHmac('sha256', stateKey).update(body).digest('base64url'));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  const v = JSON.parse(Buffer.from(body, 'base64url').toString()) as { t: string; u: string; s: string; e: number };
  return v.e > Date.now() ? v : null;
}

export async function authorizationUrl(state: string, loginHint?: string) {
  const cfg = await googleConfig();
  if (!cfg) throw new AppError(409, 'DRIVE_NOT_AVAILABLE', 'Google Drive is not available yet. The Classora team has to switch it on.');
  const q = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: driveRedirectUri(),
    response_type: 'code',
    scope: `openid email ${DRIVE_SCOPE}`,
    access_type: 'offline',
    prompt: 'consent select_account', // always returns a refresh token; lets them pick the account
    include_granted_scopes: 'true',
    state,
    ...(loginHint ? { login_hint: loginHint } : {}),
  });
  return `${AUTH_URL}?${q}`;
}

async function tokenRequest(params: Record<string, string>) {
  const cfg = await googleConfig();
  if (!cfg) throw new AppError(409, 'DRIVE_NOT_AVAILABLE', 'Google Drive is not available yet.');
  const res = await gfetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret, ...params }),
  });
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string };
  return { ok: res.ok, body };
}

/** Finish "Connect Google Drive": store the account for the tenant. */
export async function completeConnection(tenantId: string, userId: string, code: string) {
  const { ok, body } = await tokenRequest({ code, redirect_uri: driveRedirectUri(), grant_type: 'authorization_code' });
  if (!ok || !body.access_token) throw new AppError(400, 'DRIVE_CONNECT_FAILED', 'Google did not accept the sign-in. Please try again.');
  if (!body.scope?.split(' ').includes(DRIVE_SCOPE)) {
    throw new AppError(400, 'DRIVE_PERMISSION_MISSING', 'Please tick the Google Drive permission when you connect.');
  }
  if (!body.refresh_token) throw new AppError(400, 'DRIVE_CONNECT_FAILED', 'Google did not give long-term access. Remove Classora from your Google account’s third-party access and connect again.');
  const info = await gfetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { authorization: `Bearer ${body.access_token}` } });
  const email = ((await info.json().catch(() => ({}))) as { email?: string }).email?.toLowerCase();
  if (!email) throw new AppError(400, 'DRIVE_CONNECT_FAILED', 'Could not read the Google account’s email.');

  const data = { refreshTokenEnc: encryptSecret(body.refresh_token), status: 'active' as const, lastError: null, connectedByUserId: userId };
  const account = await prisma.driveAccount.upsert({
    where: { tenantId_googleEmail: { tenantId, googleEmail: email } },
    create: { tenantId, googleEmail: email, ...data },
    update: data,
  });
  tokenCache.set(account.id, { token: body.access_token, exp: Date.now() + (body.expires_in ?? 3000) * 1000 - 60_000 });
  await refreshQuota(account).catch(() => undefined);
  return account;
}

// ── Access tokens ───────────────────────────────────────────────────────
const tokenCache = new Map<string, { token: string; exp: number }>();

async function accessToken(account: DriveAccount): Promise<string> {
  const hit = tokenCache.get(account.id);
  if (hit && hit.exp > Date.now()) return hit.token;
  const { ok, body } = await tokenRequest({ refresh_token: decryptSecret(account.refreshTokenEnc), grant_type: 'refresh_token' });
  if (!ok || !body.access_token) {
    if (body.error === 'invalid_grant') {
      // Password changed / access removed: the institute must press "Connect again".
      await prisma.driveAccount.update({ where: { id: account.id }, data: { status: 'reconnect', lastError: 'Google access was removed. Connect again.' } });
    }
    throw new AppError(502, 'DRIVE_TOKEN_FAILED', 'Google Drive access has expired. Connect the account again.');
  }
  tokenCache.set(account.id, { token: body.access_token, exp: Date.now() + (body.expires_in ?? 3000) * 1000 - 60_000 });
  return body.access_token;
}

async function driveApi(account: DriveAccount, url: string, init: RequestInit = {}) {
  const token = await accessToken(account);
  return gfetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${token}` } });
}

// ── Folder, quota ───────────────────────────────────────────────────────
async function ensureFolder(account: DriveAccount, instituteName: string): Promise<string> {
  if (account.folderId) return account.folderId;
  const res = await driveApi(account, 'https://www.googleapis.com/drive/v3/files?fields=id', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: `Classora – ${instituteName}`.slice(0, 200), mimeType: 'application/vnd.google-apps.folder' }),
  });
  const body = (await res.json().catch(() => ({}))) as { id?: string };
  if (!res.ok || !body.id) throw new Error(`Could not create the Drive folder (${res.status})`);
  await prisma.driveAccount.update({ where: { id: account.id }, data: { folderId: body.id } });
  return body.id;
}

export async function refreshQuota(account: DriveAccount) {
  const res = await driveApi(account, 'https://www.googleapis.com/drive/v3/about?fields=storageQuota');
  const q = ((await res.json().catch(() => ({}))) as { storageQuota?: { limit?: string; usage?: string } }).storageQuota;
  if (!res.ok || !q) return account;
  return prisma.driveAccount.update({
    where: { id: account.id },
    data: { quotaLimitBytes: q.limit ? BigInt(q.limit) : null, quotaUsedBytes: q.usage ? BigInt(q.usage) : null, quotaCheckedAt: new Date() },
  });
}

const freeBytes = (a: DriveAccount) => (a.quotaLimitBytes == null ? Number.MAX_SAFE_INTEGER : Number(a.quotaLimitBytes - (a.quotaUsedBytes ?? 0n)));

// ── Upload / download ───────────────────────────────────────────────────
async function uploadToDrive(account: DriveAccount, folderId: string, file: StoredFile): Promise<string> {
  const start = await driveApi(account, 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id', {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': file.mimeType, 'x-upload-content-length': String(file.sizeBytes) },
    body: JSON.stringify({ name: file.originalName, parents: [folderId], appProperties: { classoraFileId: file.id } }),
  });
  const location = start.headers.get('location');
  if (!start.ok || !location) throw new Error(`Drive upload could not start (${start.status})`);
  const res = await gfetch(location, {
    method: 'PUT',
    headers: { 'content-type': file.mimeType, 'content-length': String(file.sizeBytes) },
    body: Readable.toWeb(openRead(file.storageKey)) as ReadableStream,
    duplex: 'half',
  } as RequestInit);
  const body = (await res.json().catch(() => ({}))) as { id?: string };
  if (!res.ok || !body.id) throw new Error(`Drive upload failed (${res.status})`);
  return body.id;
}

/** Stream a file's content from Drive (used when the server copy was removed). */
export async function downloadFromDrive(file: StoredFile, range?: { start: number; end: number }): Promise<Readable> {
  const account = file.driveAccountId ? await prisma.driveAccount.findUnique({ where: { id: file.driveAccountId } }) : null;
  if (!account || account.status === 'disconnected') throw new AppError(410, 'FILE_UNAVAILABLE', 'This file is stored in a Google Drive that is no longer connected.');
  const res = await driveApi(account, `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.driveFileId!)}?alt=media`, {
    headers: range ? { range: `bytes=${range.start}-${range.end}` } : {},
  });
  if (!res.ok || !res.body) throw new AppError(502, 'DRIVE_DOWNLOAD_FAILED', 'Could not load the file from Google Drive. Try again in a minute.');
  return Readable.fromWeb(res.body as never);
}

async function downloadAll(file: StoredFile): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of await downloadFromDrive(file)) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks);
}

/** Disconnect: forget the token (and revoke it at Google). Refuses while files exist only in this Drive. */
export async function disconnectAccount(tenantId: string, accountId: string) {
  const account = await prisma.driveAccount.findFirst({ where: { id: accountId, tenantId } });
  if (!account) return null;
  const onlyThere = await prisma.storedFile.count({ where: { driveAccountId: accountId, localDeletedAt: { not: null }, deletedAt: null } });
  if (onlyThere > 0) {
    throw new AppError(409, 'FILES_ONLY_IN_DRIVE', `${onlyThere} file(s) are stored only in this Google Drive. Ask the Classora team to bring them back to the server first.`);
  }
  await gfetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(decryptSecret(account.refreshTokenEnc))}`, { method: 'POST' }).catch(() => undefined);
  tokenCache.delete(accountId);
  return prisma.driveAccount.update({ where: { id: accountId }, data: { status: 'disconnected', refreshTokenEnc: encryptSecret('revoked') } });
}

// ── The sync job ────────────────────────────────────────────────────────
/**
 * Every 5 minutes:
 *  1. copy new files to Drive (account with the most free space),
 *  2. remove server copies already in Drive, for institutes that agreed,
 *  3. bring files back to the server, where requested.
 * DELIBERATE cross-tenant scan; each step works on one tenant's own rows.
 */
export async function syncDrive(limit = 50) {
  const result = { uploaded: 0, failed: 0, removedFromServer: 0, restored: 0 };
  const accounts = await prisma.driveAccount.findMany({ where: { status: 'active' }, include: { tenant: { select: { name: true } } } });
  const byTenant = new Map<string, typeof accounts>();
  for (const a of accounts) byTenant.set(a.tenantId, [...(byTenant.get(a.tenantId) ?? []), a]);

  for (const [tenantId, list] of byTenant) {
    const pending = await prisma.storedFile.findMany({
      where: { tenantId, driveSyncedAt: null, deletedAt: null, localDeletedAt: null, driveAttempts: { lt: MAX_SYNC_ATTEMPTS } },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });
    for (const file of pending) {
      try {
        if (!(await exists(file.storageKey))) throw new Error('Server copy is missing');
        // Freshen quotas hourly, then pick the account with the most room.
        const fresh = await Promise.all(list.map(async (a) => (!a.quotaCheckedAt || Date.now() - a.quotaCheckedAt.getTime() > 3600_000 ? { ...(await refreshQuota(a)), tenant: a.tenant } : a)));
        const target = fresh.filter((a) => freeBytes(a) > file.sizeBytes).sort((a, b) => freeBytes(b) - freeBytes(a))[0];
        if (!target) throw new Error('Connected Google Drives are full. Connect another account.');
        const folderId = await ensureFolder(target, target.tenant.name);
        const driveFileId = await uploadToDrive({ ...target, folderId }, folderId, file);
        await prisma.storedFile.update({ where: { id: file.id }, data: { driveAccountId: target.id, driveFileId, driveSyncedAt: new Date(), driveError: null } });
        target.quotaUsedBytes = (target.quotaUsedBytes ?? 0n) + BigInt(file.sizeBytes);
        result.uploaded++;
      } catch (e) {
        await prisma.storedFile.update({ where: { id: file.id }, data: { driveAttempts: { increment: 1 }, driveError: (e as Error).message.slice(0, 300) } });
        result.failed++;
      }
    }
  }

  // Server copies: remove (agreed) or bring back (requested).
  const policies = await prisma.tenantStorageSettings.findMany({ where: { OR: [{ keepServerCopy: false }, { restoreRequested: true }] } });
  for (const p of policies) {
    if (p.restoreRequested) {
      const driveOnly = await prisma.storedFile.findMany({ where: { tenantId: p.tenantId, localDeletedAt: { not: null }, deletedAt: null }, take: limit });
      for (const f of driveOnly) {
        try {
          await writeFileBuffer(f.storageKey, await downloadAll(f));
          await prisma.storedFile.update({ where: { id: f.id }, data: { localDeletedAt: null } });
          result.restored++;
        } catch (e) {
          await prisma.storedFile.update({ where: { id: f.id }, data: { driveError: `Restore failed: ${(e as Error).message}`.slice(0, 300) } });
        }
      }
      if (driveOnly.length < limit) await prisma.tenantStorageSettings.update({ where: { id: p.id }, data: { restoreRequested: false } });
    } else if (!p.keepServerCopy) {
      const safe = await prisma.storedFile.findMany({
        where: { tenantId: p.tenantId, localDeletedAt: null, deletedAt: null, driveSyncedAt: { not: null }, driveAccount: { status: 'active' } },
        take: limit,
      });
      for (const f of safe) {
        await removeFile(f.storageKey);
        await prisma.storedFile.update({ where: { id: f.id }, data: { localDeletedAt: new Date() } });
        result.removedFromServer++;
      }
    }
  }
  return result;
}
