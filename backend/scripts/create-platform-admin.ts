/**
 * Create (or promote) a platform admin. Safe on any database: never deletes anything.
 *
 *   npm run create-admin -- --email owner@cygnatrix.com --phone 9876543210 --name "Owner" --password "S3cure-pass"
 *
 * If a user with that email or phone exists, they are promoted and their password is set.
 */
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';
import { normalizeIndianPhone } from '../src/lib/phone';

function arg(name: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
}

async function main() {
  const email = arg('email')?.trim().toLowerCase();
  const phone = normalizeIndianPhone(arg('phone') ?? '');
  const name = arg('name') ?? 'Platform Admin';
  const password = arg('password');

  if (!email || !phone || !password) {
    throw new Error('Usage: npm run create-admin -- --email <email> --phone <10-digit> --password <password> [--name <name>]');
  }
  if (password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    throw new Error('Password must be 8+ characters with a letter and a number');
  }

  const prisma = new PrismaClient();
  try {
    const byEmail = await prisma.user.findUnique({ where: { email } });
    const byPhone = await prisma.user.findUnique({ where: { phone } });
    if (byEmail && byPhone && byEmail.id !== byPhone.id) {
      throw new Error('That email and phone belong to two different users');
    }
    const existing = byEmail ?? byPhone;
    const passwordHash = await bcrypt.hash(password, 12);
    const user = existing
      ? await prisma.user.update({ where: { id: existing.id }, data: { isPlatformAdmin: true, passwordHash, email, phone } })
      : await prisma.user.create({ data: { email, phone, name, passwordHash, isPlatformAdmin: true } });
    console.log(`${existing ? 'Promoted' : 'Created'} platform admin ${user.email} (${user.phone})`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
