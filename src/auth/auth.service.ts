import { BadRequestException, ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { createHash, randomBytes } from 'crypto';
import { IsEmail, IsString, Matches, MinLength } from 'class-validator';
import { MailService, PrismaService, RealtimeBus } from '../common/common.module';
import { NotificationsService } from '../notifications/notifications.service';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const STRONG = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,}$/;

export class RegisterDto {
  @IsString() @MinLength(2) fullName: string;
  @IsEmail() email: string;
  @Matches(/^\+?[0-9]{10,15}$/, { message: 'Enter a valid phone number' }) phone: string;
  @Matches(STRONG, { message: 'Password needs 8+ characters with upper, lower case and a number' }) password: string;
}
export class LoginDto { @IsString() identifier: string; @IsString() password: string; }
export class RefreshDto { @IsString() refreshToken: string; }
export class ForgotDto { @IsEmail() email: string; }
export class ResetDto {
  @IsString() token: string;
  @Matches(STRONG, { message: 'Password needs 8+ characters with upper, lower case and a number' }) password: string;
}

@Injectable()
export class AuthService {
  constructor(private prisma: PrismaService, private jwt: JwtService, private mail: MailService, private notifications: NotificationsService, private bus: RealtimeBus) {}

  private async issueTokens(userId: string) {
    const accessToken = await this.jwt.signAsync({ sub: userId }, { secret: process.env.JWT_ACCESS_SECRET || 'dev-access', expiresIn: '15m' });
    const refreshToken = randomBytes(48).toString('hex');
    await this.prisma.refreshToken.create({
      data: { userId, tokenHash: sha(refreshToken), expiresAt: new Date(Date.now() + 30 * 864e5) },
    });
    return { accessToken, refreshToken };
  }

  private async publicUser(id: string) {
    const u = await this.prisma.user.findUniqueOrThrow({
      where: { id }, include: { roles: { include: { role: { include: { permissions: { include: { permission: true } } } } } } },
    });
    return {
      id: u.id, fullName: u.fullName, email: u.email, phone: u.phone, avatarUrl: u.avatarUrl, type: u.type,
      roles: u.roles.map((r) => r.role.name),
      permissions: [...new Set(u.roles.flatMap((r) => r.role.permissions.map((p) => p.permission.key)))],
    };
  }

  async register(dto: RegisterDto) {
    const email = dto.email.toLowerCase().trim();
    const exists = await this.prisma.user.findFirst({ where: { OR: [{ email }, { phone: dto.phone }] } });
    if (exists) throw new ConflictException('An account with this email or phone already exists');
    const user = await this.prisma.user.create({
      data: { fullName: dto.fullName.trim(), email, phone: dto.phone, passwordHash: await bcrypt.hash(dto.password, 12) },
    });
    await this.notifications.notify(user.id, 'Welcome to White House', 'Your account is ready. Explore our menu and order your favourites.');
    this.bus.toStaff('customer:new', { id: user.id });
    return { user: await this.publicUser(user.id), ...(await this.issueTokens(user.id)) };
  }

  async login(dto: LoginDto) {
    const id = dto.identifier.trim();
    const user = await this.prisma.user.findFirst({ where: { OR: [{ email: id.toLowerCase() }, { phone: id }] } });
    if (!user || !(await bcrypt.compare(dto.password, user.passwordHash))) throw new UnauthorizedException('Invalid credentials');
    if (user.status !== 'ACTIVE') throw new UnauthorizedException('This account is not active');
    return { user: await this.publicUser(user.id), ...(await this.issueTokens(user.id)) };
  }

  async refresh(token: string) {
    const rec = await this.prisma.refreshToken.findUnique({ where: { tokenHash: sha(token) } });
    if (!rec || rec.revokedAt || rec.expiresAt < new Date()) {
      if (rec?.revokedAt) await this.prisma.refreshToken.updateMany({ where: { userId: rec.userId, revokedAt: null }, data: { revokedAt: new Date() } });
      throw new UnauthorizedException('Session expired');
    }
    await this.prisma.refreshToken.update({ where: { id: rec.id }, data: { revokedAt: new Date() } });
    const user = await this.prisma.user.findUnique({ where: { id: rec.userId } });
    if (!user || user.status !== 'ACTIVE') throw new UnauthorizedException('Account unavailable');
    return this.issueTokens(user.id);
  }

  async logout(token: string) {
    await this.prisma.refreshToken.updateMany({ where: { tokenHash: sha(token), revokedAt: null }, data: { revokedAt: new Date() } });
    return { success: true };
  }

  async forgot(email: string) {
    const user = await this.prisma.user.findUnique({ where: { email: email.toLowerCase().trim() } });
    if (user) {
      const token = randomBytes(32).toString('hex');
      await this.prisma.passwordReset.create({ data: { userId: user.id, tokenHash: sha(token), expiresAt: new Date(Date.now() + 3600e3) } });
      await this.mail.send(user.email, 'Reset your White House password',
        `Use this code in the app to reset your password (valid for 1 hour):\n\n${token}\n\nIf you didn't request this, ignore this email.`);
    }
    return { message: 'If that email exists, a reset code has been sent.' };
  }

  async reset(dto: ResetDto) {
    const rec = await this.prisma.passwordReset.findUnique({ where: { tokenHash: sha(dto.token) } });
    if (!rec || rec.usedAt || rec.expiresAt < new Date()) throw new BadRequestException('Invalid or expired reset code');
    const passwordHash = await bcrypt.hash(dto.password, 12);
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: rec.userId }, data: { passwordHash } }),
      this.prisma.passwordReset.update({ where: { id: rec.id }, data: { usedAt: new Date() } }),
      this.prisma.refreshToken.updateMany({ where: { userId: rec.userId, revokedAt: null }, data: { revokedAt: new Date() } }),
    ]);
    return { message: 'Password updated. Please sign in.' };
  }

  me(id: string) { return this.publicUser(id); }
}
