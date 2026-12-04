import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { addMember, auth, createTenant, createUser, makeApp, prisma, randomIp, tokenFor } from './helpers';

let app: FastifyInstance;
beforeAll(async () => {
  app = await makeApp();
});
afterAll(() => app.close());

/** Smallest valid website, like the editor makes. */
export function sampleDoc(over: Record<string, unknown> = {}) {
  return {
    version: 2,
    theme: { primary: '#ed7555', secondary: '#10223e', accent: '#23857c', background: '#fffdf8', headingFont: 'Manrope', bodyFont: 'DM Sans', radius: 'soft' },
    announcement: { enabled: true, text: 'Admissions open', button: { label: 'Book a session', link: { kind: 'enquiry' } } },
    header: { showLogin: true, loginLabel: 'Student login', cta: { label: 'Enquire now', link: { kind: 'enquiry' } } },
    menu: [
      { id: 'm1', label: 'Programmes', link: { kind: 'section', sectionId: 's2' } },
      { id: 'm2', label: 'About', link: { kind: 'page', pageId: 'about' }, children: [{ id: 'm3', label: 'Results', link: { kind: 'url', href: 'https://example.com/results' } }] },
    ],
    footer: { about: 'We teach.', columns: [], address: 'Pune', phone: '+91 98765 43210', email: 'hi@example.com', socials: [] },
    pages: [
      {
        id: 'home', title: 'Home', slug: '',
        sections: [
          { id: 's1', type: 'hero', props: { headline: 'Learn with *clarity*', text: 'Hi', primary: { label: 'Explore', link: { kind: 'section', sectionId: 's2' } }, stats: [{ value: '12+', label: 'years' }] } },
          { id: 's2', type: 'programmes', props: { heading: 'Programmes', items: [{ id: 'p1', title: 'JEE', icon: 'target', tone: 'coral' }] } },
          { id: 's3', type: 'batches', hidden: true, props: { heading: 'Batches' } },
        ],
      },
      { id: 'about', title: 'About us', slug: 'about-us', sections: [{ id: 's4', type: 'richText', props: { heading: 'About', body: 'Since 2012.' } }] },
    ],
    ...over,
  };
}

describe('website builder', () => {
  it('draft → publish → live; brand colour follows the theme; not live before publishing', async () => {
    const T = await createTenant();
    const owner = auth(T.token, T.host);
    const empty = (await app.inject({ method: 'GET', url: '/api/v1/admin/site', headers: owner })).json();
    expect(empty).toMatchObject({ draft: null, published: null, hasUnpublished: false });

    const doc = sampleDoc();
    const save = await app.inject({ method: 'PUT', url: '/api/v1/admin/site/draft', headers: owner, payload: { doc } });
    expect(save.statusCode, save.body).toBe(200);
    const after = (await app.inject({ method: 'GET', url: '/api/v1/admin/site', headers: owner })).json();
    expect(after.hasUnpublished).toBe(true);
    expect(after.draft.pages[1].slug).toBe('about-us');

    // Visitors still see the old site.
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/site', headers: { host: T.host } })).json().doc).toBeNull();

    const pub = await app.inject({ method: 'POST', url: '/api/v1/admin/site/publish', headers: owner });
    expect(pub.statusCode, pub.body).toBe(200);
    const live = (await app.inject({ method: 'GET', url: '/api/v1/public/site', headers: { host: T.host } })).json();
    expect(live.doc.pages[0].sections[0].props.headline).toBe('Learn with *clarity*');
    expect(live.branding.brandColor).toBe('#ed7555');
    expect((await app.inject({ method: 'GET', url: '/api/v1/admin/site', headers: owner })).json().hasUnpublished).toBe(false);

    // Discard goes back to the live version.
    await app.inject({ method: 'PUT', url: '/api/v1/admin/site/draft', headers: owner, payload: { doc: sampleDoc({ menu: [] }) } });
    expect((await app.inject({ method: 'POST', url: '/api/v1/admin/site/discard', headers: owner })).statusCode).toBe(200);
    const back = (await app.inject({ method: 'GET', url: '/api/v1/admin/site', headers: owner })).json();
    expect(back.draft.menu).toHaveLength(2);
    expect(back.hasUnpublished).toBe(false);
  });

  it('rejects unsafe or broken documents with a clear message', async () => {
    const T = await createTenant();
    const save = (doc: unknown) => app.inject({ method: 'PUT', url: '/api/v1/admin/site/draft', headers: auth(T.token, T.host), payload: { doc } });
    const bad = [
      sampleDoc({ menu: [{ id: 'x', label: 'Hack', link: { kind: 'url', href: 'javascript:alert(1)' } }] }),
      sampleDoc({ theme: { ...sampleDoc().theme, primary: 'red' } }),
      sampleDoc({ theme: { ...sampleDoc().theme, logoUrl: 'http://insecure.example/logo.png' } }),
      sampleDoc({ pages: [{ id: 'a', title: 'A', slug: '', sections: [] }, { id: 'b', title: 'B', slug: '', sections: [] }] }),
      sampleDoc({ pages: [{ id: 'a', title: 'A', slug: '', sections: [] }, { id: 'b', title: 'B', slug: 'admin', sections: [] }] }),
      sampleDoc({ pages: [{ id: 'a', title: 'A', slug: '', sections: [{ id: 'q', type: 'script', props: {} }] }] }),
      sampleDoc({ version: 1 }),
    ];
    for (const doc of bad) {
      const r = await save(doc);
      expect(r.statusCode, JSON.stringify(doc).slice(0, 80)).toBe(r.json().code === 'SITE_INVALID' ? 422 : 400);
      expect(r.json().message).toBeTruthy();
    }
    const reserved = await save(sampleDoc({ pages: [{ id: 'a', title: 'A', slug: '', sections: [] }, { id: 'b', title: 'B', slug: 'admin', sections: [] }] }));
    expect(reserved.json().message).toContain('admin');
    // Nothing was stored.
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: T.tenant.id } })).siteDraftJson).toBeNull();
  });

  it('embeds: trusted services by link, any HTML as sandboxed code; everything else refused', async () => {
    const T = await createTenant();
    const save = (props: object) =>
      app.inject({
        method: 'PUT', url: '/api/v1/admin/site/draft', headers: auth(T.token, T.host),
        payload: { doc: sampleDoc({ pages: [{ id: 'home', title: 'Home', slug: '', sections: [{ id: 'e1', type: 'embed', props }] }] }) },
      });
    for (const url of ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'https://youtu.be/dQw4w9WgXcQ', 'https://phet.colorado.edu/sims/html/build-a-molecule/latest/build-a-molecule_en.html', 'https://www.geogebra.org/material/iframe/id/abc', 'https://www.google.com/maps/embed?pb=x', 'https://docs.google.com/forms/d/e/x/viewform?embedded=true']) {
      expect((await save({ mode: 'url', url })).statusCode, url).toBe(200);
    }
    for (const url of ['https://evil.example/x', 'http://phet.colorado.edu/x', 'javascript:alert(1)', 'https://www.google.com/search?q=x', 'https://sites.google.com/view/x']) {
      const r = await save({ mode: 'url', url });
      expect(r.statusCode, url).toBe(422);
      expect(r.json().message).toContain('can’t be embedded');
    }
    const sim = '<!doctype html><canvas id="c"></canvas><script>document.title = "sim"</script>';
    expect((await save({ mode: 'code', code: sim, height: 640, width: 'wide' })).statusCode).toBe(200);
    expect((await save({ mode: 'code', code: 'x'.repeat(200_001) })).statusCode).toBe(422);
    expect((await save({ mode: 'code', code: sim, height: 50 })).statusCode).toBe(422);
  });

  it('only the owner edits the website', async () => {
    const T = await createTenant();
    const staff = await createUser('Staff');
    await addMember(T.tenant.id, staff.id, 'staff');
    const student = await createUser('Student');
    await addMember(T.tenant.id, student.id, 'student');
    for (const u of [staff, student]) {
      const r = await app.inject({ method: 'PUT', url: '/api/v1/admin/site/draft', headers: auth(tokenFor(u.id), T.host), payload: { doc: sampleDoc() } });
      expect(r.statusCode).toBe(403);
    }
  });
});

describe('website enquiries', () => {
  it('anyone can send one; the team sees and updates it; bots and floods are stopped', async () => {
    const T = await createTenant();
    const ip = randomIp();
    const send = (payload: object) => app.inject({ method: 'POST', url: '/api/v1/public/enquiries', headers: { host: T.host, 'x-forwarded-for': ip }, remoteAddress: ip, payload });

    const ok = await send({ name: 'Priya Mehra', phone: '+91 98765 43210', studentClass: 'Class 11', interest: 'JEE', source: 'home' });
    expect(ok.statusCode, ok.body).toBe(201);
    expect((await send({ name: 'x', phone: '12' })).statusCode).toBe(400);
    // Hidden field filled (a bot, or browser autofill): still kept, but closed and flagged, no email.
    expect((await send({ name: 'Maybe Bot', phone: '+91 90000 00000', website: 'http://spam' })).statusCode).toBe(201);

    const owner = auth(T.token, T.host);
    const flagged = (await app.inject({ method: 'GET', url: '/api/v1/admin/enquiries?status=closed', headers: owner })).json();
    expect(flagged.items).toHaveLength(1);
    expect(flagged.items[0]).toMatchObject({ name: 'Maybe Bot', status: 'closed' });
    expect(flagged.items[0].note).toContain('possible spam');
    expect(await prisma.emailOutbox.count({ where: { tenantId: T.tenant.id, template: 'tenant.enquiry' } })).toBe(0);
    const list = (await app.inject({ method: 'GET', url: '/api/v1/admin/enquiries?status=new', headers: owner })).json();
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ name: 'Priya Mehra', interest: 'JEE', status: 'new' });
    expect(list.counts.new).toBe(1);

    const upd = await app.inject({ method: 'PATCH', url: `/api/v1/admin/enquiries/${list.items[0].id}`, headers: owner, payload: { status: 'contacted', note: 'Called, coming Monday' } });
    expect(upd.json().enquiry).toMatchObject({ status: 'contacted', note: 'Called, coming Monday' });

    // Students can't read enquiries; other institutes can't see them.
    const student = await createUser('S');
    await addMember(T.tenant.id, student.id);
    expect((await app.inject({ method: 'GET', url: '/api/v1/admin/enquiries', headers: auth(tokenFor(student.id), T.host) })).statusCode).toBe(403);
    const other = await createTenant();
    expect((await app.inject({ method: 'GET', url: '/api/v1/admin/enquiries', headers: auth(other.token, other.host) })).json().items).toHaveLength(0);

    // Flood: 5 per 10 minutes per visitor.
    for (let i = 0; i < 3; i++) await send({ name: `Lead ${i}`, phone: '+91 90000 0000' + i });
    expect((await send({ name: 'One more', phone: '+91 91111 11111' })).statusCode).toBe(429);
  });
});
