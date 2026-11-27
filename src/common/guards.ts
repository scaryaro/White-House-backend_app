import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { IS_PUBLIC, PERMS_KEY, STAFF_ONLY, can } from './decorators';

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(private reflector: Reflector) { super(); }
  canActivate(ctx: ExecutionContext) {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    return super.canActivate(ctx);
  }
}

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private reflector: Reflector) {}
  canActivate(ctx: ExecutionContext) {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    const user = ctx.switchToHttp().getRequest().user;
    if (!user) return false;
    const staffOnly = this.reflector.getAllAndOverride<boolean>(STAFF_ONLY, [ctx.getHandler(), ctx.getClass()]);
    if (staffOnly && user.type !== 'STAFF') throw new ForbiddenException('Staff access only');
    const perms = this.reflector.getAllAndOverride<string[]>(PERMS_KEY, [ctx.getHandler(), ctx.getClass()]);
    if (!perms || perms.length === 0) return true;
    if (user.type !== 'STAFF' || !can(user, ...perms)) throw new ForbiddenException('Insufficient permissions');
    return true;
  }
}
