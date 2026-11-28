import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { addMember, auth, createBatch, createTenant, createUser, enroll, makeApp, prisma, tokenFor } from './helpers';
import { setGoogleFetch, syncDrive } from '../src/services/drive.service';
import { decryptSecret } from '../src/lib/secret-box';

const APP = 'classora.cygnatrix.com';
const PDF = Buffer.from('%PDF-1.4\n% test file\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

/** multipart/form-data body with one file. */
function multipart(name: string, data: Buffer, type = 'application/octet-stream') {
  const boundary = `----test${Math.random().toString(16).slice(2)}`;
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: ${type}\r\n\r\n`),
    data,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return { body, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

/** In-memory Google: OAuth, userinfo, Drive files, quota. */
function fakeGoogle() {
  const files = new Map<string, Buffer>();
  let n = 0;
  const state = { revoked: false, email: 'records@gmail.com' };
  const json = (b: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json', ...headers } });
  const f = (async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? 'GET';
    if (url === 'https://oauth2.googleapis.com/token') {
      const p = new URLSearchParams(String(init.body));
      if (p.get('grant_type') === 'refresh_token' && state.revoked) return json({ error: 'invalid_grant' }, 400);
      return json({ access_token: `at-${++n}`, refresh_token: 'rt-secret', expires_in: 3600, scope: 'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/drive.file' });
    }
    if (url.startsWith('https://oauth2.googleapis.com/revoke')) return json({});
    if (url.includes('/v1/userinfo')) return json({ email: state.email });
    if (url.includes('/drive/v3/about')) return json({ storageQuota: { limit: String(15 * 1024 ** 3), usage: '1000' } });
    if (url.startsWith('https://www.googleapis.com/drive/v3/files?') && method === 'POST') return json({ id: 'folder-1' });
    if (url.startsWith('https://www.googleapis.com/upload/drive/v3/files')) return json({}, 200, { location: `https://upload.fake/session/${++n}` });
    if (url.startsWith('https://upload.fake/session/') && method === 'PUT') {
      const chunks: Buffer[] = [];
      for await (const c of init.body as unknown as AsyncIterable<Uint8Array>) chunks.push(Buffer.from(c));
      const id = `drive-${++n}`;
      files.set(id, Buffer.concat(chunks));
      return json({ id });
    }
    const m = url.match(/drive\/v3\/files\/([^?]+)\?alt=media/);
    if (m) {
      const data = files.get(decodeURIComponent(m[1]));
      if (!data) return new Response('missing', { status: 404 });
      return new Response(new Uint8Array(data), { status: 200 });
    }
    throw new Error(`Unexpected Google call: ${method} ${url}`);
  }) as typeof fetch;
  return { fetch: f, files, state };
}

describe('files: private storage, permission-checked links', () => {
  let app: FastifyInstance;
  let T: Awaited<ReturnType<typeof createTenant>>;
  let batchId: string;
  let student: { token: string; membershipId: string };
  const call = (token: string, method: 'GET' | 'POST', url: string, payload?: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method, url: `/api/v1${url}`, headers: { ...auth(token, T.host), ...headers }, ...(payload !== undefined ? { payload: payload as never } : {}) });
  const upload = (token: string, name: string, data: Buffer, purpose = 'material') => {
    const m = multipart(name, data);
    return call(token, 'POST', `/files?purpose=${purpose}`, m.body, m.headers);
  };

  beforeAll(async () => {
    app = await makeApp();
    T = await createTenant('pro');
    batchId = (await createBatch(T.tenant.id)).id;
    const u = await createUser('Student');
    const m = await addMember(T.tenant.id, u.id);
    await enroll(T.tenant.id, batchId, m.id);
    student = { token: tokenFor(u.id), membershipId: m.id };
  });
  afterAll(() => app.close());

  it('checks the real content and type, and who uploads', async () => {
    const ok = await upload(T.token, 'Chapter 1 notes.pdf', PDF);
    expect(ok.statusCode, ok.body).toBe(201);
    expect(ok.json().file).toMatchObject({ name: 'Chapter 1 notes.pdf', mimeType: 'application/pdf', sizeBytes: PDF.length, onServer: true });
    expect((await upload(T.token, 'notes.pdf', Buffer.from('<html><script>alert(1)</script></html>'))).json().code).toBe('FILE_CONTENT_MISMATCH');
    expect((await upload(T.token, 'virus.exe', Buffer.from('MZ....'))).json().code).toBe('FILE_TYPE_NOT_ALLOWED');
    expect((await upload(T.token, 'page.svg', Buffer.from('<svg/>'))).json().code).toBe('FILE_TYPE_NOT_ALLOWED');
    expect((await upload(student.token, 'x.pdf', PDF)).statusCode).toBe(403);
  });

  it('students open materials of their batch through short-lived signed links; every open is logged', async () => {
    const fileId = (await upload(T.token, 'algebra.pdf', PDF)).json().file.id;
    const mat = await call(T.token, 'POST', '/admin/materials', { title: 'Algebra', type: 'pdf', fileId, batchId });
    expect(mat.statusCode, mat.body).toBe(201);

    const link = await call(student.token, 'POST', `/files/${fileId}/link`, {});
    expect(link.statusCode, link.body).toBe(200);
    const url = link.json().url as string;
    expect(url).toMatch(new RegExp(`^/api/v1/files/${fileId}/content\\?u=`));
    const content = await app.inject({ method: 'GET', url, headers: { host: T.host } }); // no login header needed
    expect(content.statusCode).toBe(200);
    expect(content.rawPayload.equals(PDF)).toBe(true);
    expect(content.headers['content-type']).toBe('application/pdf');
    expect(content.headers['x-content-type-options']).toBe('nosniff');
    // Range requests (video seeking)
    const part = await app.inject({ method: 'GET', url, headers: { host: T.host, range: 'bytes=0-3' } });
    expect(part.statusCode).toBe(206);
    expect(part.payload).toBe('%PDF');
    // Logged: the full open, and a fresh open starting at byte 0. A seek further in is not a new open.
    await app.inject({ method: 'GET', url, headers: { host: T.host, range: 'bytes=4-7' } });
    expect(await prisma.fileAccessLog.count({ where: { fileId } })).toBe(2);
    // Tampered or expired links fail
    expect((await app.inject({ method: 'GET', url: url.replace(/s=[^&]+/, 's=forged'), headers: { host: T.host } })).json().code).toBe('LINK_EXPIRED');

    // Another student (not in the batch) can't get a link
    const other = await createUser('Other');
    await addMember(T.tenant.id, other.id);
    expect((await call(tokenFor(other.id), 'POST', `/files/${fileId}/link`, {})).statusCode).toBe(404);
    // Removed from the batch → an already-issued link stops working
    await prisma.batchStudent.updateMany({ where: { membershipId: student.membershipId }, data: { leftAt: new Date() } });
    expect((await app.inject({ method: 'GET', url, headers: { host: T.host } })).statusCode).toBe(404);
    await prisma.batchStudent.updateMany({ where: { membershipId: student.membershipId }, data: { leftAt: null } });
    // Another institute can't see it at all
    const U = await createTenant('pro');
    expect((await app.inject({ method: 'POST', url: `/api/v1/files/${fileId}/link`, headers: auth(U.token, U.host), payload: {} })).statusCode).toBe(404);
  });

  it('website images are public; only the owner uploads them', async () => {
    const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0]);
    const r = await upload(T.token, 'logo.png', PNG, 'branding');
    expect(r.statusCode, r.body).toBe(201);
    const pub = await app.inject({ method: 'GET', url: r.json().publicUrl, headers: { host: T.host } });
    expect(pub.statusCode).toBe(200);
    expect(pub.headers['cache-control']).toContain('public');
    expect((await upload(T.token, 'doc.pdf', PDF, 'branding')).json().code).toBe('FILE_TYPE_NOT_ALLOWED'); // images only
  });
});

describe('Google Drive: connect, copy, remove server copies with consent, bring back', () => {
  let app: FastifyInstance;
  let T: Awaited<ReturnType<typeof createTenant>>;
  let admin: string;
  const google = fakeGoogle();

  beforeAll(async () => {
    // Platform settings are global: start from "Google Drive not set up".
    await prisma.platformSetting.deleteMany({ where: { key: { startsWith: 'google.' } } });
    setGoogleFetch(google.fetch);
    app = await makeApp();
    T = await createTenant('pro');
    admin = tokenFor((await createUser('Super')).id, true);
  });
  afterAll(() => app.close());

  it('full lifecycle', async () => {
    const owner = (method: 'GET' | 'POST', url: string, payload?: unknown) =>
      app.inject({ method, url: `/api/v1${url}`, headers: auth(T.token, T.host), ...(payload !== undefined ? { payload: payload as never } : {}) });
    const platform = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
      app.inject({ method, url: `/api/v1/platform${url}`, headers: auth(admin, APP), ...(payload !== undefined ? { payload: payload as never } : {}) });

    // Not available until the super admin saves Google keys.
    expect((await owner('POST', '/admin/integrations/google-drive/connect')).json().code).toBe('DRIVE_NOT_AVAILABLE');
    expect((await platform('PUT', '/integrations/google', { clientId: 'bad-id' })).statusCode).toBe(400);
    expect((await platform('PUT', '/integrations/google', { clientId: '123-abc.apps.googleusercontent.com', clientSecret: 'GOCSPX-secret' })).statusCode).toBe(200);
    const integ = (await platform('GET', '/integrations')).json();
    expect(integ.googleDrive).toMatchObject({ clientId: '123-abc.apps.googleusercontent.com', hasClientSecret: true, redirectUri: 'https://classora.cygnatrix.com/api/v1/integrations/google-drive/callback' });
    expect(JSON.stringify(integ)).not.toContain('GOCSPX-secret');

    // Owner connects: Google URL with drive.file only + signed state
    const { url } = (await owner('POST', '/admin/integrations/google-drive/connect')).json();
    const u = new URL(url);
    expect(u.searchParams.get('scope')).toBe('openid email https://www.googleapis.com/auth/drive.file');
    expect(u.searchParams.get('access_type')).toBe('offline');
    const state = u.searchParams.get('state')!;
    // Forged state is refused
    expect((await app.inject({ method: 'GET', url: `/api/v1/integrations/google-drive/callback?code=x&state=${state}x`, headers: { host: APP } })).headers.location).toContain('/platform/login');
    const cb = await app.inject({ method: 'GET', url: `/api/v1/integrations/google-drive/callback?code=auth-code&state=${encodeURIComponent(state)}`, headers: { host: APP } });
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toBe(`https://classora.cygnatrix.com/${T.slug}/admin/settings?tab=storage&drive=connected`);
    const acc = await prisma.driveAccount.findFirstOrThrow({ where: { tenantId: T.tenant.id } });
    expect(acc).toMatchObject({ googleEmail: 'records@gmail.com', status: 'active' });
    expect(acc.refreshTokenEnc).not.toContain('rt-secret');
    expect(decryptSecret(acc.refreshTokenEnc)).toBe('rt-secret');

    // Upload → job copies it to Drive
    const m = multipart('notes.pdf', PDF);
    const fileId = (await app.inject({ method: 'POST', url: '/api/v1/files?purpose=material', headers: { ...auth(T.token, T.host), ...m.headers }, payload: m.body })).json().file.id;
    const r1 = await syncDrive();
    expect(r1.uploaded).toBeGreaterThanOrEqual(1);
    const synced = await prisma.storedFile.findUniqueOrThrow({ where: { id: fileId } });
    expect(synced.driveSyncedAt).not.toBeNull();
    expect(google.files.get(synced.driveFileId!)!.equals(PDF)).toBe(true);
    expect((await owner('GET', '/admin/integrations/google-drive')).json().files).toMatchObject({ inDrive: 1, pending: 0 });

    // Removing server copies needs a recorded agreement.
    expect((await platform('POST', `/storage/${T.tenant.id}/policy`, { keepServerCopy: false })).statusCode).toBe(400);
    expect((await platform('POST', `/storage/${T.tenant.id}/policy`, { keepServerCopy: false, consentNote: 'Owner agreed by email on 10 Nov' })).statusCode).toBe(200);
    expect((await syncDrive()).removedFromServer).toBeGreaterThanOrEqual(1);
    expect((await prisma.storedFile.findUniqueOrThrow({ where: { id: fileId } })).localDeletedAt).not.toBeNull();
    // Still opens — now served from Drive
    const link = (await owner('POST', `/files/${fileId}/link`, {})).json().url;
    const fromDrive = await app.inject({ method: 'GET', url: link, headers: { host: T.host } });
    expect(fromDrive.statusCode).toBe(200);
    expect(fromDrive.rawPayload.equals(PDF)).toBe(true);
    // Super admin storage page shows it
    const row = (await platform('GET', '/storage')).json().items.find((i: { tenant: { id: string } }) => i.tenant.id === T.tenant.id);
    expect(row).toMatchObject({ drive: { onlyInDrive: 1 }, policy: { keepServerCopy: false, consentNote: 'Owner agreed by email on 10 Nov' } });

    // Can't disconnect while files live only in that Drive
    expect((await owner('POST', `/admin/integrations/google-drive/accounts/${acc.id}/disconnect`)).json().code).toBe('FILES_ONLY_IN_DRIVE');
    // Bring them back
    await platform('POST', `/storage/${T.tenant.id}/restore`);
    expect((await syncDrive()).restored).toBeGreaterThanOrEqual(1);
    expect((await prisma.storedFile.findUniqueOrThrow({ where: { id: fileId } })).localDeletedAt).toBeNull();
    expect((await owner('POST', `/admin/integrations/google-drive/accounts/${acc.id}/disconnect`)).statusCode).toBe(200);

    // Google access removed (password changed / app removed) → "Connect again", and the file waits.
    google.state.revoked = true;
    const { encryptSecret } = await import('../src/lib/secret-box');
    const second = await prisma.driveAccount.create({
      data: { tenantId: T.tenant.id, googleEmail: 'second@gmail.com', refreshTokenEnc: encryptSecret('rt-secret'), connectedByUserId: T.owner.id },
    });
    const m2 = multipart('later.pdf', PDF);
    const laterId = (await app.inject({ method: 'POST', url: '/api/v1/files?purpose=material', headers: { ...auth(T.token, T.host), ...m2.headers }, payload: m2.body })).json().file.id;
    await syncDrive();
    expect((await prisma.driveAccount.findUniqueOrThrow({ where: { id: second.id } })).status).toBe('reconnect');
    const later = await prisma.storedFile.findUniqueOrThrow({ where: { id: laterId } });
    expect(later.driveSyncedAt).toBeNull();
    expect(later.driveError).toMatch(/expired|Connect/i);
  });
});
