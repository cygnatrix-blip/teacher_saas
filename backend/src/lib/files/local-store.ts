/**
 * Private file store on this server's disk.
 *
 *   <STORAGE_DIR>/tenants/<tenantId>/<yyyy>/<mm>/<fileId>
 *
 * Keys are generated here (never from user input), files are written to a temp
 * name and renamed when complete, and the folder is never served directly: files
 * reach users only through the permission-checked routes in modules/files.
 */
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { env } from '../../config/env';
import { AppError } from '../errors';

export const STORAGE_ROOT = path.resolve(env.STORAGE_DIR);

export function newStorageKey(tenantId: string, fileId: string, at = new Date()) {
  const yyyy = at.getUTCFullYear();
  const mm = String(at.getUTCMonth() + 1).padStart(2, '0');
  return `tenants/${tenantId}/${yyyy}/${mm}/${fileId}`;
}

/** Absolute path for a key, refusing anything that would escape the storage root. */
export function absPath(key: string) {
  const p = path.resolve(STORAGE_ROOT, key);
  if (!p.startsWith(STORAGE_ROOT + path.sep)) throw new Error('Invalid storage key');
  return p;
}

/**
 * Stream an upload to disk. Enforces the size limit while streaming (a client
 * can't lie with Content-Length), and returns size + SHA-256.
 */
export async function writeFileStream(key: string, input: Readable, maxBytes: number) {
  const target = absPath(key);
  await fs.mkdir(path.dirname(target), { recursive: true });
  const tmp = `${target}.${randomUUID()}.part`;
  const hash = createHash('sha256');
  let size = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      size += chunk.length;
      if (size > maxBytes) return cb(new AppError(413, 'FILE_TOO_LARGE', `The file is larger than ${Math.round(maxBytes / 1048576)} MB`));
      hash.update(chunk);
      cb(null, chunk);
    },
  });
  try {
    await pipeline(input, meter, createWriteStream(tmp, { flags: 'wx', mode: 0o640 }));
    await fs.rename(tmp, target);
  } catch (e) {
    await fs.rm(tmp, { force: true });
    throw e;
  }
  return { size, sha256: hash.digest('hex') };
}

/** Write bytes we already hold (e.g. a file downloaded back from Google Drive). */
export async function writeFileBuffer(key: string, data: Buffer) {
  const target = absPath(key);
  await fs.mkdir(path.dirname(target), { recursive: true });
  const tmp = `${target}.${randomUUID()}.part`;
  await fs.writeFile(tmp, data, { mode: 0o640 });
  await fs.rename(tmp, target);
}

export const openRead = (key: string, range?: { start: number; end: number }) => createReadStream(absPath(key), range);

export async function exists(key: string) {
  try {
    await fs.access(absPath(key));
    return true;
  } catch {
    return false;
  }
}

export async function removeFile(key: string) {
  await fs.rm(absPath(key), { force: true });
}

/** Total bytes on disk for one tenant (super admin "File storage" page). */
export async function tenantDiskUsage(tenantId: string): Promise<number> {
  const dir = absPath(`tenants/${tenantId}/x`).replace(/[\\/]x$/, '');
  let total = 0;
  async function walk(d: string) {
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else total += (await fs.stat(p)).size;
    }
  }
  await walk(dir);
  return total;
}

/** Remove every file of a tenant (permanent institute deletion). */
export async function removeTenantFolder(tenantId: string) {
  const dir = absPath(`tenants/${tenantId}/x`).replace(/[\\/]x$/, '');
  await fs.rm(dir, { recursive: true, force: true });
}
