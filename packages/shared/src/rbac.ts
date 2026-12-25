import type { OrgRole, Permission } from './types.js';

export const ORG_ROLES: readonly OrgRole[] = ['viewer', 'operator', 'admin', 'owner'] as const;

export const ROLE_RANK: Record<OrgRole, number> = {
  viewer: 1,
  operator: 2,
  admin: 3,
  owner: 4,
};

const VIEWER_PERMISSIONS: readonly Permission[] = [
  'overview:read',
  'runs:read',
  'snapshots:read',
  'storage:read',
  'schedules:read',
  'restores:read',
  'alerts:read',
  'audit:read',
  'sessions:own_manage',
];

const OPERATOR_PERMISSIONS: readonly Permission[] = [
  ...VIEWER_PERMISSIONS,
  'runs:trigger',
  'snapshots:verify',
  'storage:verify',
  'restores:dry_run',
];

const ADMIN_PERMISSIONS: readonly Permission[] = [
  ...OPERATOR_PERMISSIONS,
  'storage:manage',
  'schedules:manage',
  'restores:execute',
  'alerts:manage',
  'compliance:export',
  'members:read',
  'members:manage',
  'sessions:org_manage',
];

const OWNER_PERMISSIONS: readonly Permission[] = [
  ...ADMIN_PERMISSIONS,
  'members:manage_owners',
];

const ROLE_PERMISSION_SETS: Record<OrgRole, ReadonlySet<Permission>> = {
  viewer: new Set(VIEWER_PERMISSIONS),
  operator: new Set(OPERATOR_PERMISSIONS),
  admin: new Set(ADMIN_PERMISSIONS),
  owner: new Set(OWNER_PERMISSIONS),
};

export function hasPermission(role: OrgRole, permission: Permission): boolean {
  return ROLE_PERMISSION_SETS[role]?.has(permission) ?? false;
}

export function getPermissionsForRole(role: OrgRole): Permission[] {
  return Array.from(ROLE_PERMISSION_SETS[role] ?? []);
}

/**
 * Strictly maps a Clerk organization role claim (v1 `org_role` or v2 `o.rol`)
 * to VaultS3's least-privilege RBAC role set. Unknown roles fail-closed to 'viewer'.
 */
export function normalizeClerkOrgRole(rawRole: string | undefined | null): OrgRole {
  if (!rawRole || typeof rawRole !== 'string') {
    return 'viewer';
  }
  const normalized = rawRole.trim().toLowerCase().replace(/^org:/, '');
  switch (normalized) {
    case 'owner':
    case 'super_admin':
    case 'superadmin':
      return 'owner';
    case 'admin':
    case 'administrator':
      return 'admin';
    case 'operator':
    case 'member':
    case 'backup_operator':
    case 'basic_member':
      return 'operator';
    case 'viewer':
    case 'auditor':
    case 'readonly':
    case 'read_only':
    default:
      return 'viewer';
  }
}

/**
 * Enforces anti-privilege-escalation checks when one member attempts to change
 * another member's role or status.
 */
export function evaluateRoleChangeAllowed(params: {
  actorRole: OrgRole;
  actorMemberId: string;
  targetMemberId: string;
  targetCurrentRole: OrgRole;
  nextRole: OrgRole;
  activeOwnerCount: number;
}): { allowed: true } | { allowed: false; reason: string; code: 'self_modification' | 'forbidden' | 'last_owner' } {
  const { actorRole, actorMemberId, targetMemberId, targetCurrentRole, nextRole, activeOwnerCount } = params;

  if (actorMemberId === targetMemberId) {
    return {
      allowed: false,
      code: 'self_modification',
      reason: 'You cannot modify your own role',
    };
  }

  if (!hasPermission(actorRole, 'members:manage')) {
    return {
      allowed: false,
      code: 'forbidden',
      reason: 'Insufficient permissions to manage organization members',
    };
  }

  if ((targetCurrentRole === 'owner' || nextRole === 'owner') && !hasPermission(actorRole, 'members:manage_owners')) {
    return {
      allowed: false,
      code: 'forbidden',
      reason: 'Only an organization owner can modify or assign the owner role',
    };
  }

  if (targetCurrentRole === 'owner' && nextRole !== 'owner' && activeOwnerCount <= 1) {
    return {
      allowed: false,
      code: 'last_owner',
      reason: 'Cannot demote the last active owner of the organization',
    };
  }

  return { allowed: true };
}
