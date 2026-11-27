import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { PrismaService } from './common.module';
import { AuthUser } from './decorators';

export async function loadAuthUser(prisma: PrismaService, id: string): Promise<AuthUser> {
  const u = await prisma.user.findUnique({
    where: { id },
    include: { roles: { include: { role: { include: { permissions: { include: { permission: true } } } } } } },
  });
  if (!u || u.status !== 'ACTIVE') throw new UnauthorizedException('Account unavailable');
  return {
    id: u.id, email: u.email, fullName: u.fullName, type: u.type,
    roles: u.roles.map((r) => r.role.name),
    permissions: [...new Set(u.roles.flatMap((r) => r.role.permissions.map((p) => p.permission.key)))],
  };
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(private prisma: PrismaService) {
    super({ jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(), secretOrKey: process.env.JWT_ACCESS_SECRET || 'dev-access' });
  }
  validate(payload: { sub: string }) { return loadAuthUser(this.prisma, payload.sub); }
}
