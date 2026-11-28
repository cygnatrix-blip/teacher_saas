/**
 * Render every email template with sample data, for review in a browser.
 *   npm run email:preview [-- <output dir>]      (default: ./email-previews, git-ignored)
 * Open <output dir>/index.html. Nothing is sent.
 */
import fs from 'node:fs';
import path from 'node:path';
import { platformEmails, tenantEmails, type RenderedEmail } from '../src/lib/email/templates';

const out = path.resolve(process.argv[2] ?? 'email-previews');
const inst = 'Sharma Classes';
const samples: [string, string, RenderedEmail][] = [
  ['platform', 'otp (teacher sign-up)', platformEmails.otp({ code: '482913', minutes: 10 })],
  ['platform', 'otp (student, institute has no email yet)', platformEmails.otp({ code: '482913', minutes: 10, institute: inst })],
  ['platform', 'application received', platformEmails.applicationReceived({ name: 'Rahul Sharma', institute: inst, kind: 'coaching centre', reservedUrl: 'https://classora.cygnatrix.com/sharma' })],
  ['platform', 'new application (to admins)', platformEmails.newApplicationForAdmin({ institute: inst, kind: 'coaching centre', owner: 'Rahul Sharma', phone: '+919831024816', consoleUrl: 'https://classora.cygnatrix.com/platform/approvals' })],
  ['platform', 'approved', platformEmails.approved({ name: 'Rahul Sharma', institute: inst, url: 'https://classora.cygnatrix.com/sharma', adminUrl: 'https://classora.cygnatrix.com/sharma/admin' })],
  ['platform', 'rejected', platformEmails.rejected({ name: 'Rahul Sharma', institute: inst, reason: 'The registration document is not readable.', fixUrl: 'https://classora.cygnatrix.com/teacher-signup' })],
  ['institute', 'otp (student / parent)', tenantEmails.otp({ institute: inst, code: '482913', minutes: 10 })],
  ['institute', 'test email', tenantEmails.test({ institute: inst })],
  ['institute', 'staff added', tenantEmails.staffAdded({ institute: inst, name: 'Priya Sen', title: 'Physics teacher', loginUrl: 'https://classora.cygnatrix.com/platform/login' })],
  ['institute', 'student approved', tenantEmails.studentApproved({ institute: inst, name: 'Aarav Mehta', appUrl: 'https://classora.cygnatrix.com/sharma/app' })],
  ['institute', 'exam published', tenantEmails.examPublished({ institute: inst, name: 'Aarav Mehta', exam: 'Quadratic equations · Test 2', opens: '1 Dec 2026, 6:00 pm', closes: '1 Dec 2026, 8:00 pm', minutes: 45, url: 'https://classora.cygnatrix.com/sharma/app/exams', rules: 'Once you start, stay on the exam screen in full screen until you submit. Leaving it for more than 5 seconds ends your exam. Copy and paste are turned off.' })],
  ['institute', 'results released', tenantEmails.resultsReleased({ institute: inst, name: 'Aarav Mehta', exam: 'Quadratic equations · Test 2', url: 'https://classora.cygnatrix.com/sharma/app/exams/123/result' })],
];

fs.mkdirSync(out, { recursive: true });
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const rows = samples.map(([who, name, e], i) => {
  const file = `${String(i + 1).padStart(2, '0')}-${name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.html`;
  fs.writeFileSync(path.join(out, file), e.html);
  fs.writeFileSync(path.join(out, file.replace('.html', '.txt')), `Subject: ${e.subject}\n\n${e.text}`);
  return `<tr><td>${who}</td><td>${esc(name)}</td><td><a href="${file}">${esc(e.subject)}</a></td><td><a href="${file.replace('.html', '.txt')}">text</a></td></tr>`;
});
fs.writeFileSync(
  path.join(out, 'index.html'),
  `<!doctype html><meta charset="utf-8"><title>Email previews</title><body style="font-family:system-ui;padding:24px"><h1>Email previews</h1>
<p>Platform = sent from Classora's account. Institute = sent from the institute's own email.</p>
<table cellpadding="8" border="1" style="border-collapse:collapse"><tr><th>Sender</th><th>Template</th><th>Subject (HTML)</th><th>Plain text</th></tr>${rows.join('')}</table>`,
);
console.log(`Wrote ${samples.length} previews to ${out}${path.sep}index.html`);
