import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret } from '../../src/lib/secret-box';
import { assertSafeSmtpHost, friendlySmtpError, isPrivateAddress } from '../../src/lib/email/mailer';
import { escapeHtml, platformEmails, tenantEmails } from '../../src/lib/email/templates';

describe('secret box', () => {
  it('round-trips, uses a fresh IV each time, and detects tampering', () => {
    const a = encryptSecret('app-password-123');
    const b = encryptSecret('app-password-123');
    expect(a).not.toBe(b);
    expect(a).not.toContain('app-password');
    expect(decryptSecret(a)).toBe('app-password-123');
    const raw = Buffer.from(a.slice(3), 'base64');
    raw[raw.length - 1] ^= 1;
    expect(() => decryptSecret(`v1:${raw.toString('base64')}`)).toThrow();
  });
});

describe('SMTP host safety (SSRF)', () => {
  it('knows private and public addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1']) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    for (const ip of ['142.250.183.108', '8.8.8.8', '2607:f8b0:4004:c1b::6c']) expect(isPrivateAddress(ip), ip).toBe(false);
  });
  it('rejects internal hosts and non-mail ports', async () => {
    await expect(assertSafeSmtpHost('127.0.0.1', 587)).rejects.toMatchObject({ code: 'SMTP_HOST_NOT_ALLOWED' });
    await expect(assertSafeSmtpHost('169.254.169.254', 465)).rejects.toMatchObject({ code: 'SMTP_HOST_NOT_ALLOWED' });
    await expect(assertSafeSmtpHost('localhost', 465)).rejects.toMatchObject({ code: 'SMTP_HOST_NOT_ALLOWED' });
    await expect(assertSafeSmtpHost('smtp.gmail.com', 6379)).rejects.toMatchObject({ code: 'SMTP_PORT_NOT_ALLOWED' });
    await expect(assertSafeSmtpHost('smtp.gmail.com', 465)).resolves.toBeUndefined();
  });
  it('explains auth failures in plain words', () => {
    expect(friendlySmtpError({ code: 'EAUTH', message: '535 5.7.8 Username and Password not accepted' })).toMatch(/App Password/);
    expect(friendlySmtpError({ code: 'ETIMEDOUT' })).toMatch(/server name and port/);
  });
});

describe('templates', () => {
  it('escape everything that comes from users', () => {
    expect(escapeHtml('<script>"&\'')).toBe('&lt;script&gt;&quot;&amp;&#39;');
    const e = tenantEmails.examPublished({ institute: 'A&B <Classes>', name: '<img src=x>', exam: 'Quiz', opens: 'x', closes: 'y', minutes: 30, url: 'https://a.in/app/exams' });
    expect(e.html).not.toContain('<img src=x>');
    expect(e.html).toContain('&lt;img src=x&gt;');
    expect(e.text).toContain('<img src=x>'); // plain text part is not HTML
  });
  it('platform emails name the institute and the next step', () => {
    const r = platformEmails.rejected({ name: 'Ravi', institute: 'Ravi Classes', reason: 'Document unclear', fixUrl: 'https://x/teacher-signup' });
    expect(r.subject).toContain('Ravi Classes');
    expect(r.text).toContain('Document unclear');
    expect(r.html).toContain('https://x/teacher-signup');
  });
});
