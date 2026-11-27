import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PermissionsGuard } from '../src/common/guards';
import { PERMS_KEY, STAFF_ONLY, can } from '../src/common/decorators';

const ctx = (user: any, meta: Record<string, unknown>) => ({
  getHandler: () => 'h', getClass: () => 'c',
  switchToHttp: () => ({ getRequest: () => ({ user }) }),
  __meta: meta,
}) as any;
const reflector = (meta: Record<string, unknown>) => ({ getAllAndOverride: (k: string) => meta[k] }) as unknown as Reflector;
const staff = (perms: string[], roles: string[] = []) => ({ id: 's', type: 'STAFF', roles, permissions: perms });
const customer = { id: 'c', type: 'CUSTOMER', roles: [], permissions: [] };

describe('PermissionsGuard (server-side RBAC)', () => {
  it('blocks customers from permission-protected routes', () => {
    const g = new PermissionsGuard(reflector({ [PERMS_KEY]: ['orders.manage'] }));
    expect(() => g.canActivate(ctx(customer, {}))).toThrow(ForbiddenException);
  });
  it('blocks staff lacking the permission', () => {
    const g = new PermissionsGuard(reflector({ [PERMS_KEY]: ['products.manage'] }));
    expect(() => g.canActivate(ctx(staff(['support.chat']), {}))).toThrow(ForbiddenException);
  });
  it('allows staff holding the permission', () => {
    const g = new PermissionsGuard(reflector({ [PERMS_KEY]: ['products.manage'] }));
    expect(g.canActivate(ctx(staff(['products.manage']), {}))).toBe(true);
  });
  it('lets SUPER_ADMIN through everything', () => {
    const g = new PermissionsGuard(reflector({ [PERMS_KEY]: ['staff.manage'] }));
    expect(g.canActivate(ctx(staff([], ['SUPER_ADMIN']), {}))).toBe(true);
    expect(can(staff([], ['SUPER_ADMIN']) as any, 'anything')).toBe(true);
  });
  it('allows any authenticated user on routes with no permission requirement', () => {
    const g = new PermissionsGuard(reflector({}));
    expect(g.canActivate(ctx(customer, {}))).toBe(true);
  });
  it('staffOnly rejects customers', () => {
    const g = new PermissionsGuard(reflector({ [STAFF_ONLY]: true }));
    expect(() => g.canActivate(ctx(customer, {}))).toThrow(ForbiddenException);
  });
});
