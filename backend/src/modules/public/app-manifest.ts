/**
 * Each institute is its own installable app (PWA):
 *   GET …/public/manifest.webmanifest   name, colour, start page and icons of the institute
 *   GET …/public/app-icon.svg            a square icon with the institute's initial and colour
 * On the institute's own domain the app lives at "/", on Classora at "/<slug>/".
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { siteRepository } from '../../repositories/site.repository';
import { isSiteDoc } from '../../lib/site-doc';
import { Errors } from '../../lib/errors';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const hex = (c: string | null | undefined, fallback: string) => (c && /^#[0-9a-fA-F]{6}$/.test(c) ? c : fallback);

async function profile(req: FastifyRequest) {
  const p = await siteRepository.tenantProfile(req.tenant!.id);
  if (!p) throw Errors.notFound('Site');
  const doc = isSiteDoc(p.siteJson) ? p.siteJson : null;
  const name = (doc?.theme.brandName || p.name).trim();
  return {
    name,
    color: hex(doc?.theme.primary ?? p.brandColor, '#533afd'),
    logo: doc?.theme.logoUrl || p.logoUrl || null,
    description: p.tagline || `${name} on Classora: classes, attendance, fees and online exams.`,
    base: req.tenant!.via === 'domain' ? '' : `/${p.slug}`,
    api: req.tenant!.via === 'domain' ? '/api/v1/public' : `/api/v1/t/${p.slug}/public`,
  };
}

export async function appManifestRoutes(app: FastifyInstance) {
  app.get('/manifest.webmanifest', async (req, reply) => {
    const t = await profile(req);
    const icons = [
      ...(t.logo ? [{ src: t.logo, sizes: '512x512', purpose: 'any' }] : []),
      { src: `${t.api}/app-icon.svg`, sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
      { src: `${t.api}/app-icon.svg?maskable=1`, sizes: 'any', type: 'image/svg+xml', purpose: 'maskable' },
      // Raster fallbacks for platforms that need PNG.
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    ];
    reply.header('content-type', 'application/manifest+json; charset=utf-8').header('cache-control', 'public, max-age=3600');
    return {
      id: `${t.base}/`,
      name: t.name,
      short_name: t.name.length > 14 ? t.name.split(/\s+/)[0].slice(0, 14) : t.name,
      description: t.description.slice(0, 300),
      start_url: `${t.base}/?source=pwa`,
      scope: `${t.base}/`,
      display: 'standalone',
      orientation: 'any',
      background_color: '#ffffff',
      theme_color: t.color,
      categories: ['education'],
      icons,
      shortcuts: [
        { name: 'Student login', url: `${t.base}/login` },
        { name: 'My classes', url: `${t.base}/app` },
      ],
    };
  });

  app.get('/app-icon.svg', async (req, reply) => {
    const t = await profile(req);
    const maskable = (req.query as { maskable?: string }).maskable === '1';
    const letter = esc((t.name.match(/[\p{L}\p{N}]/u)?.[0] ?? '•').toUpperCase());
    const svg = maskable
      ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" fill="${t.color}"/><text x="256" y="256" dy=".35em" text-anchor="middle" font-family="Segoe UI,Arial,sans-serif" font-weight="700" font-size="220" fill="#fff">${letter}</text></svg>`
      : `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect x="16" y="16" width="480" height="480" rx="112" fill="${t.color}"/><text x="256" y="256" dy=".35em" text-anchor="middle" font-family="Segoe UI,Arial,sans-serif" font-weight="700" font-size="280" fill="#fff">${letter}</text></svg>`;
    reply.header('content-type', 'image/svg+xml; charset=utf-8').header('cache-control', 'public, max-age=86400').header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'");
    return svg;
  });
}
