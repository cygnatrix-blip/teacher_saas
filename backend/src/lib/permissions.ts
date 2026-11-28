/**
 * Who may do what inside an institute.
 *
 *  - The OWNER (tenants.owner_user_id) can do everything, in every batch, and is
 *    the only one who can manage staff, the website, domains and settings.
 *  - TEACHERS (role "teacher", coaching centres only) and STAFF (role "staff")
 *    get a set of permission keys. null in the DB = the defaults for their role.
 *  - Batch scope: unless `allBatches` is set, a teacher/staff member only works
 *    with the batches assigned to them (batch_staff): their attendance, tests and
 *    exams are limited to those batches.
 *
 * Every check runs on the server. The frontend reads GET /admin/access only to
 * decide what to show.
 */
import type { FastifyRequest } from 'fastify';
import type { Membership } from '@prisma/client';
import { AppError, Errors } from './errors';
import { requireRole } from '../plugins/auth';

export const PERMISSIONS = {
  'students.view': 'See students and their records',
  'students.manage': 'Add, approve and edit students',
  'batches.manage': 'Create and edit batches',
  'attendance.mark': 'Take attendance',
  'fees.manage': 'Invoices, payments and fee reminders',
  'tests.manage': 'Offline tests and marks',
  'materials.manage': 'Upload study material',
  'notices.manage': 'Post notices',
  'questions.manage': 'Write and upload questions in the question bank',
  'exams.manage': 'Create, publish and grade online exams',
} as const;
export type Permission = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];
export const isPermission = (p: unknown): p is Permission => typeof p === 'string' && p in PERMISSIONS;

/** Ready-made roles the owner can start from (and then adjust). */
export const ROLE_PRESETS = [
  {
    key: 'teacher',
    label: 'Teacher',
    role: 'teacher' as const,
    description: 'Teaches batches: attendance, tests, materials, notices, questions and online exams.',
    permissions: ['students.view', 'attendance.mark', 'tests.manage', 'materials.manage', 'notices.manage', 'questions.manage', 'exams.manage'] as Permission[],
  },
  {
    key: 'question_setter',
    label: 'Question setter',
    role: 'staff' as const,
    description: 'Writes and uploads questions to the question bank. Cannot create or publish exams.',
    permissions: ['questions.manage'] as Permission[],
  },
  {
    key: 'exam_coordinator',
    label: 'Exam coordinator',
    role: 'staff' as const,
    description: 'Builds exams from the question bank, publishes them and grades answers.',
    permissions: ['students.view', 'questions.manage', 'exams.manage'] as Permission[],
  },
  {
    key: 'front_office',
    label: 'Front office',
    role: 'staff' as const,
    description: 'Admissions and day-to-day: students, batches, attendance, notices.',
    permissions: ['students.view', 'students.manage', 'batches.manage', 'attendance.mark', 'notices.manage'] as Permission[],
  },
  {
    key: 'accountant',
    label: 'Accountant',
    role: 'staff' as const,
    description: 'Fees, payments and reminders.',
    permissions: ['students.view', 'fees.manage'] as Permission[],
  },
];

/** Defaults when a membership has no explicit list (least privilege for staff). */
export function defaultPermissions(role: Membership['role']): Permission[] {
  if (role === 'teacher') return ROLE_PRESETS[0].permissions;
  if (role === 'staff') return ['students.view'];
  return [];
}

export interface Access {
  membershipId: string;
  userId: string;
  role: 'teacher' | 'staff';
  isOwner: boolean;
  permissions: Set<Permission>;
  /** null = every batch */
  batchIds: string[] | null;
}

const cache = new WeakMap<FastifyRequest, Access>();
const loadMember = requireRole('teacher', 'staff');

/** Resolves (once per request) what the caller may do in this institute. */
export async function loadAccess(req: FastifyRequest): Promise<Access> {
  const hit = cache.get(req);
  if (hit) return hit;
  await loadMember(req);
  const m = req.membership!;
  const isOwner = req.tenant!.ownerUserId === m.userId;
  let access: Access;
  if (isOwner) {
    access = { membershipId: m.id, userId: m.userId, role: 'teacher', isOwner, permissions: new Set(ALL_PERMISSIONS), batchIds: null };
  } else {
    const stored = Array.isArray(m.permissions) ? (m.permissions as unknown[]).filter(isPermission) : null;
    const batchIds = m.allBatches
      ? null
      : (await req.db!.batchStaff.findMany({ where: { membershipId: m.id }, select: { batchId: true } })).map((b) => b.batchId);
    access = {
      membershipId: m.id,
      userId: m.userId,
      role: m.role as 'teacher' | 'staff',
      isOwner,
      permissions: new Set(stored ?? defaultPermissions(m.role)),
      batchIds,
    };
  }
  cache.set(req, access);
  return access;
}

export const can = (a: Access, p: Permission) => a.permissions.has(p);

/** preHandler: any one of the listed permissions. */
export function requirePermission(...anyOf: Permission[]) {
  return async (req: FastifyRequest) => {
    const a = await loadAccess(req);
    if (!anyOf.some((p) => a.permissions.has(p))) {
      throw new AppError(403, 'PERMISSION_DENIED', `You don’t have permission for this. Ask the institute owner for “${PERMISSIONS[anyOf[0]]}”.`, { required: anyOf });
    }
  };
}

/** preHandler: the institute owner only. */
export async function requireOwner(req: FastifyRequest) {
  const a = await loadAccess(req);
  if (!a.isOwner) throw Errors.forbidden('Only the institute owner can do this', 'OWNER_ONLY');
}

export const inScope = (a: Access, batchId: string) => a.batchIds === null || a.batchIds.includes(batchId);

export function assertBatchesInScope(a: Access, batchIds: string[]) {
  const outside = batchIds.filter((id) => !inScope(a, id));
  if (outside.length) {
    throw new AppError(403, 'BATCH_NOT_ASSIGNED', 'You are not assigned to some of these batches. Ask the owner to assign them to you.', { batchIds: outside });
  }
}

/** Prisma filter fragment for "batches I work with". */
export const batchWhere = (a: Access) => (a.batchIds === null ? {} : { id: { in: a.batchIds } });

export function presentAccess(a: Access) {
  return {
    isOwner: a.isOwner,
    role: a.role,
    permissions: [...a.permissions],
    allBatches: a.batchIds === null,
    batchIds: a.batchIds ?? [],
  };
}
