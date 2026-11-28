import type { Prisma, User } from '@prisma/client';
import { prisma } from '../lib/prisma';

export type PublicUser = Omit<User, 'passwordHash'>;

export const toPublicUser = ({ passwordHash: _ph, ...u }: User): PublicUser => u;

export const userRepository = {
  findById: (id: string) => prisma.user.findUnique({ where: { id } }),
  findByPhone: (phone: string) => prisma.user.findUnique({ where: { phone } }),
  findByEmail: (email: string) => prisma.user.findUnique({ where: { email } }),
  create: (data: Prisma.UserCreateInput) => prisma.user.create({ data }),
  update: (id: string, data: Prisma.UserUpdateInput) => prisma.user.update({ where: { id }, data }),

  /** Students linked to a parent account (the parent's own data only). */
  childrenOf: (parentUserId: string) =>
    prisma.guardianship.findMany({
      where: { parentUserId },
      select: { student: { select: { id: true, name: true, avatarUrl: true } } },
    }),
};
