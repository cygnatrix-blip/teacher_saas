import { Errors } from '../../lib/errors';
import type { TenantDb } from '../../lib/prisma';
import type { ResolvedTenant } from '../../plugins/tenant';
import { siteRepository } from '../../repositories/site.repository';
import { tenantUrl } from '../../lib/tenant-url';
import { isSiteDoc } from '../../lib/site-doc';

type BatchRow = NonNullable<Awaited<ReturnType<typeof siteRepository.publicBatch>>>;

const withSeats = (b: BatchRow, counts: Map<string, number>) => {
  const enrolled = counts.get(b.id) ?? 0;
  return {
    ...b,
    schedule: b.scheduleJson,
    scheduleJson: undefined,
    feeAmountPaise: b.feeAmount,
    feeAmount: undefined,
    enrolled,
    seatsLeft: b.capacity == null ? null : Math.max(b.capacity - enrolled, 0),
  };
};

export const publicService = {
  async site(tenant: ResolvedTenant, db: TenantDb) {
    const [profile, batches] = await Promise.all([
      siteRepository.tenantProfile(tenant.id),
      siteRepository.publicBatches(db),
    ]);
    if (!profile) throw Errors.notFound('Site');
    const counts = await siteRepository.activeCounts(db, batches.map((b) => b.id));

    return {
      tenant: {
        id: profile.id,
        name: profile.name,
        slug: profile.slug,
        primaryDomain: profile.domains[0]?.domain ?? null,
        // Frontend should redirect here (and emit <link rel="canonical">) if it differs.
        canonicalUrl: tenantUrl(profile),
      },
      branding: { logoUrl: profile.logoUrl, brandColor: profile.brandColor },
      teacher: { name: profile.owner.name, avatarUrl: profile.owner.avatarUrl },
      tagline: profile.tagline,
      bio: profile.bio,
      subject: profile.subject,
      contact: { phone: profile.contactPhone, email: profile.contactEmail, address: profile.address },
      /** Website built in the editor (null: not built yet; `site` has older free-form content). */
      doc: isSiteDoc(profile.siteJson) ? profile.siteJson : null,
      site: isSiteDoc(profile.siteJson) ? {} : (profile.siteJson ?? {}),
      batches: batches.map((b) => withSeats(b, counts)),
    };
  },

  async batch(db: TenantDb, id: string) {
    const b = await siteRepository.publicBatch(db, id);
    if (!b) throw Errors.notFound('Batch');
    const counts = await siteRepository.activeCounts(db, [b.id]);
    return withSeats(b, counts);
  },
};
