/**
 * Email templates: plain, mobile-friendly HTML plus a text version.
 * Every dynamic value is HTML-escaped. Keep wording short and say what to do next.
 */
export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

export const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

interface Block {
  heading: string;
  paragraphs: string[]; // plain text; escaped here
  button?: { label: string; url: string };
  footer: string; // who it is from
}

function render(subject: string, b: Block): RenderedEmail {
  const p = b.paragraphs.map((t) => `<p style="margin:0 0 14px;line-height:1.55">${escapeHtml(t).replace(/\n/g, '<br>')}</p>`).join('');
  const button = b.button
    ? `<p style="margin:22px 0"><a href="${escapeHtml(b.button.url)}" style="display:inline-block;background:#533afd;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:6px;font-weight:600">${escapeHtml(b.button.label)}</a></p>`
    : '';
  const html = `<!doctype html><html><body style="margin:0;background:#f5f7fb;font-family:Segoe UI,Roboto,Arial,sans-serif;color:#1a2236">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #e3e8f0;border-radius:8px">
<tr><td style="padding:28px 28px 8px"><h1 style="margin:0 0 16px;font-size:20px">${escapeHtml(b.heading)}</h1>${p}${button}</td></tr>
<tr><td style="padding:14px 28px 24px;color:#6b7a90;font-size:12px;border-top:1px solid #eef1f6">${escapeHtml(b.footer)}</td></tr>
</table></td></tr></table></body></html>`;
  const text = [b.heading, '', ...b.paragraphs, ...(b.button ? ['', `${b.button.label}: ${b.button.url}`] : []), '', '—', b.footer].join('\n');
  return { subject, html, text };
}

const PLATFORM_FOOTER = 'Classora · You get this email because you applied to run your institute on Classora.';

// ── Platform → teacher / institute (onboarding) ─────────────────────────
export const platformEmails = {
  /** Sign-up / sign-in code. Says who asked and what to do if it wasn't them. */
  otp: (o: { code: string; minutes: number; institute?: string }) =>
    render(`${o.code} is your ${o.institute ?? 'Classora'} verification code`, {
      heading: 'Your verification code',
      paragraphs: [
        ...(o.institute ? [`You asked to join ${o.institute} on Classora.`] : []),
        `Enter this code to verify your email: ${o.code}`,
        `It expires in ${o.minutes} minutes and can be used once.`,
        'If you didn’t ask for this, ignore this email. Nobody can sign in without the code.',
      ],
      footer: 'Classora · Never share this code. Classora staff will never ask for it.',
    }),

  applicationReceived: (o: { name: string; institute: string; kind: string; reservedUrl: string }) =>
    render(`We received your application: ${o.institute}`, {
      heading: 'Application received',
      paragraphs: [
        `Hi ${o.name || 'there'},`,
        `Thanks for applying to run ${o.institute} (${o.kind}) on Classora. Our team checks every application, usually within one working day.`,
        `Your link is reserved: ${o.reservedUrl}. It goes live as soon as you are approved, and we will email you.`,
      ],
      footer: PLATFORM_FOOTER,
    }),

  newApplicationForAdmin: (o: { institute: string; kind: string; owner: string; phone: string; consoleUrl: string }) =>
    render(`New application: ${o.institute}`, {
      heading: 'New institute waiting for approval',
      paragraphs: [`${o.institute} (${o.kind})`, `Owner: ${o.owner || '—'} · ${o.phone}`],
      button: { label: 'Open approvals', url: o.consoleUrl },
      footer: 'Classora platform console',
    }),

  approved: (o: { name: string; institute: string; url: string; adminUrl: string }) =>
    render(`${o.institute} is approved and live`, {
      heading: 'You are approved',
      paragraphs: [
        `Hi ${o.name || 'there'},`,
        `${o.institute} is now live at ${o.url}.`,
        'Next: add your batches and students, and set up your own email (Settings → Email) so your students hear from you directly.',
      ],
      button: { label: 'Open your dashboard', url: o.adminUrl },
      footer: PLATFORM_FOOTER,
    }),

  domainNeedsParking: (o: { domain: string; institute: string; appHost: string; consoleUrl: string }) =>
    render(`Connect ${o.domain} on the server`, {
      heading: 'A custom domain is ready to connect',
      paragraphs: [
        `${o.institute} set up the DNS for ${o.domain} correctly.`,
        `Next: in hPanel open Websites → ${o.appHost} → Domains → Parked domains and add ${o.domain}. Then press "Mark as parked" on the Domains page. It goes live once HTTPS answers.`,
      ],
      button: { label: 'Open domains', url: o.consoleUrl },
      footer: 'Classora platform console',
    }),

  rejected: (o: { name: string; institute: string; reason: string; fixUrl: string }) =>
    render(`About your application: ${o.institute}`, {
      heading: 'We could not approve your application yet',
      paragraphs: [
        `Hi ${o.name || 'there'},`,
        `Reason: ${o.reason}`,
        'Reply to this email with the corrected details and we will review it again.',
      ],
      button: { label: 'View my application', url: o.fixUrl },
      footer: PLATFORM_FOOTER,
    }),
};

// ── Institute → its own students and staff (institute's SMTP) ───────────
const instituteFooter = (institute: string) => `${institute} · Sent by your institute.`;

export const tenantEmails = {
  test: (o: { institute: string }) =>
    render(`Test email from ${o.institute}`, {
      heading: 'Your email is set up',
      paragraphs: [`This is a test from ${o.institute} on Classora. Students and staff will now get emails from this address.`],
      footer: instituteFooter(o.institute),
    }),

  /** Student sign-up code, sent from the institute's own email. */
  otp: (o: { institute: string; code: string; minutes: number }) =>
    render(`${o.code} is your ${o.institute} verification code`, {
      heading: 'Your verification code',
      paragraphs: [
        `Enter this code to verify your email: ${o.code}`,
        `It expires in ${o.minutes} minutes and can be used once.`,
        'If you didn’t ask for this, ignore this email. Nobody can sign in without the code.',
      ],
      footer: `${o.institute} · Never share this code with anyone.`,
    }),

  /** To the institute itself: someone filled in the enquiry form on its website. */
  newEnquiry: (o: { institute: string; name: string; phone: string; email?: string | null; details: string[]; adminUrl: string }) =>
    render(`New enquiry: ${o.name}`, {
      heading: 'New enquiry from your website',
      paragraphs: [`${o.name} · ${o.phone}${o.email ? ` · ${o.email}` : ''}`, ...o.details, 'Call them back soon: quick replies win admissions.'],
      button: { label: 'Open enquiries', url: o.adminUrl },
      footer: instituteFooter(o.institute),
    }),

  staffAdded: (o: { institute: string; name: string; title: string; loginUrl: string }) =>
    render(`You have been added to ${o.institute}`, {
      heading: `Welcome to ${o.institute}`,
      paragraphs: [
        `Hi ${o.name || 'there'},`,
        `You were added to the team as ${o.title}.`,
        'Sign in with this email address: choose “Email me a code” and enter the code we send you. No password needed.',
      ],
      button: { label: 'Sign in', url: o.loginUrl },
      footer: instituteFooter(o.institute),
    }),

  studentApproved: (o: { institute: string; name: string; appUrl: string }) =>
    render(`Welcome to ${o.institute}`, {
      heading: 'Your admission is confirmed',
      paragraphs: [`Hi ${o.name || 'there'},`, `${o.institute} has approved your request. You can now see your classes, attendance, fees and exams.`],
      button: { label: 'Open my classes', url: o.appUrl },
      footer: instituteFooter(o.institute),
    }),

  examPublished: (o: { institute: string; name: string; exam: string; opens: string; closes: string; minutes: number; url: string; rules?: string }) =>
    render(`New exam: ${o.exam}`, {
      heading: o.exam,
      paragraphs: [
        `Hi ${o.name || 'there'},`,
        `${o.institute} has scheduled an online exam for you.`,
        `Opens: ${o.opens}\nCloses: ${o.closes}\nTime allowed: ${o.minutes} minutes`,
        o.rules ?? 'Once you start, stay on the exam screen until you submit.',
      ],
      button: { label: 'View exam', url: o.url },
      footer: instituteFooter(o.institute),
    }),

  resultsReleased: (o: { institute: string; name: string; exam: string; url: string }) =>
    render(`Results are out: ${o.exam}`, {
      heading: 'Your result is ready',
      paragraphs: [`Hi ${o.name || 'there'},`, `Results for ${o.exam} are now available.`],
      button: { label: 'See my result', url: o.url },
      footer: instituteFooter(o.institute),
    }),
};
