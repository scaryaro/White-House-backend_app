import { SetMetadata, createParamDecorator, ExecutionContext } from '@nestjs/common';
export const IS_PUBLIC = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC, true);
export const PERMS_KEY = 'perms';
/** Requires ANY of the listed permissions (Super Admin always passes). */
export const RequirePermissions = (...perms: string[]) => SetMetadata(PERMS_KEY, perms);
export const STAFF_ONLY = 'staffOnly';
export const StaffOnly = () => SetMetadata(STAFF_ONLY, true);
export interface AuthUser {
  id: string; email: string; fullName: string; type: 'CUSTOMER' | 'STAFF';
  roles: string[]; permissions: string[];
}
export const CurrentUser = createParamDecorator((_d, ctx: ExecutionContext): AuthUser =>
  ctx.switchToHttp().getRequest().user);
export const can = (u: AuthUser, ...perms: string[]) =>
  u.roles.includes('SUPER_ADMIN') || perms.some((p) => u.permissions.includes(p));
