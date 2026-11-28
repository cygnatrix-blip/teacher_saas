import { randomUUID } from 'node:crypto';
import { DeleteObjectsCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { env } from '../../config/env';

export interface SignedUpload {
  uploadUrl: string; // PUT the file here
  fileUrl: string; // store this on the material/logo
  key: string;
  expiresInSeconds: number;
  headers: Record<string, string>;
}

const EXPIRES = 10 * 60;
const configured = Boolean(env.S3_BUCKET && env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY);

const s3 = configured
  ? new S3Client({
      region: env.S3_REGION,
      endpoint: env.S3_ENDPOINT || undefined, // R2: https://<account>.r2.cloudflarestorage.com
      credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY },
    })
  : null;

const safeName = (n: string) =>
  n.normalize('NFKD').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(-80) || 'file';

/** Keys are namespaced by tenant so one tenant can never overwrite another's files. */
export async function signUpload(input: {
  tenantId: string;
  folder: 'materials' | 'branding';
  fileName: string;
  contentType: string;
  sizeBytes: number;
}): Promise<SignedUpload> {
  const key = `tenants/${input.tenantId}/${input.folder}/${randomUUID()}-${safeName(input.fileName)}`;
  const publicBase = env.S3_PUBLIC_URL || (env.S3_BUCKET ? `https://${env.S3_BUCKET}.s3.amazonaws.com` : 'https://files.mock.local');
  const fileUrl = `${publicBase.replace(/\/$/, '')}/${key}`;

  if (!s3) {
    return { uploadUrl: `https://uploads.mock.local/${key}?mock=1`, fileUrl, key, expiresInSeconds: EXPIRES, headers: { 'content-type': input.contentType } };
  }
  const uploadUrl = await getSignedUrl(
    s3,
    new PutObjectCommand({ Bucket: env.S3_BUCKET, Key: key, ContentType: input.contentType, ContentLength: input.sizeBytes }),
    { expiresIn: EXPIRES },
  );
  return { uploadUrl, fileUrl, key, expiresInSeconds: EXPIRES, headers: { 'content-type': input.contentType } };
}

/**
 * Permanently delete every uploaded file of a tenant (everything under tenants/<id>/).
 * Returns how many objects were removed. No-op with the mock signer (dev/tests).
 */
export async function deleteTenantFiles(tenantId: string): Promise<number> {
  if (!s3) return 0;
  const Prefix = `tenants/${tenantId}/`;
  let removed = 0;
  let ContinuationToken: string | undefined;
  do {
    const page = await s3.send(new ListObjectsV2Command({ Bucket: env.S3_BUCKET, Prefix, ContinuationToken }));
    const keys = (page.Contents ?? []).map((o) => ({ Key: o.Key! })).filter((k) => k.Key.startsWith(Prefix));
    if (keys.length) {
      await s3.send(new DeleteObjectsCommand({ Bucket: env.S3_BUCKET, Delete: { Objects: keys, Quiet: true } }));
      removed += keys.length;
    }
    ContinuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (ContinuationToken);
  return removed;
}
