import { BadRequestException, Body, Controller, Delete, Get, NotFoundException, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IsArray, IsBoolean, IsEmail, IsIn, IsOptional, IsString, Matches, MinLength } from 'class-validator';
import * as bcrypt from 'bcrypt';
import { ActivityLogService, PrismaService } from '../common/common.module';
import { AuthUser, CurrentUser, RequirePermissions, StaffOnly } from '../common/decorators';

class UpdateProfileDto {
  @IsOptional() @IsString() @MinLength(2) fullName?: string;
  @IsOptional() @Matches(/^\+?[0-9]{10,15}$/) phone?: string;
  @IsOptional() @IsString() avatarUrl?: string;
}
class AddressDto {
  @IsString() label: string; @IsString() line1: string; @IsString() city: string;
  @IsOptional() @IsString() landmark?: string; @IsOptional() @IsBoolean() isDefault?: boolean;
}
class DeviceTokenDto { @IsString() token: string; @IsOptional() @IsString() platform?: string; }
class StatusDto { @IsIn(['ACTIVE', 'SUSPENDED', 'DEACTIVATED']) status: 'ACTIVE' | 'SUSPENDED' | 'DEACTIVATED'; }
class StaffDto {
  @IsString() @MinLength(2) fullName: string; @IsEmail() email: string;
  @Matches(/^\+?[0-9]{10,15}$/) phone: string; @IsString() @MinLength(8) password: string;
  @IsArray() roles: string[];
}
class StaffUpdateDto {
  @IsOptional() @IsString() fullName?: string; @IsOptional() @IsArray() roles?: string[];
  @IsOptional() @IsIn(['ACTIVE', 'DEACTIVATED']) status?: 'ACTIVE' | 'DEACTIVATED';
  @IsOptional() @IsString() @MinLength(8) password?: string;
}
const safe = { id: true, fullName: true, email: true, phone: true, avatarUrl: true, status: true, createdAt: true, lastSeenAt: true };

@ApiTags('users')
@Controller()
export class UsersController {
  constructor(private prisma: PrismaService, private log: ActivityLogService) {}

  // ---------- customer self-service ----------
  @Get('users/me') me(@CurrentUser() u: AuthUser) { return this.prisma.user.findUnique({ where: { id: u.id }, select: { ...safe, type: true } }); }
  @Patch('users/me') async update(@CurrentUser() u: AuthUser, @Body() d: UpdateProfileDto) {
    if (d.phone) {
      const clash = await this.prisma.user.findFirst({ where: { phone: d.phone, NOT: { id: u.id } } });
      if (clash) throw new BadRequestException('Phone number already in use');
    }
    return this.prisma.user.update({ where: { id: u.id }, data: d, select: safe });
  }
  @Get('users/me/addresses') addresses(@CurrentUser() u: AuthUser) {
    return this.prisma.address.findMany({ where: { userId: u.id }, orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }] });
  }
  @Post('users/me/addresses') async addAddress(@CurrentUser() u: AuthUser, @Body() d: AddressDto) {
    if (d.isDefault) await this.prisma.address.updateMany({ where: { userId: u.id }, data: { isDefault: false } });
    return this.prisma.address.create({ data: { ...d, userId: u.id } });
  }
  @Patch('users/me/addresses/:id') async editAddress(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: AddressDto) {
    const a = await this.prisma.address.findFirst({ where: { id, userId: u.id } });
    if (!a) throw new NotFoundException();
    if (d.isDefault) await this.prisma.address.updateMany({ where: { userId: u.id }, data: { isDefault: false } });
    return this.prisma.address.update({ where: { id }, data: d });
  }
  @Delete('users/me/addresses/:id') async delAddress(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    await this.prisma.address.deleteMany({ where: { id, userId: u.id } }); return { success: true };
  }
  @Get('users/me/favorites') favorites(@CurrentUser() u: AuthUser) {
    return this.prisma.favorite.findMany({ where: { userId: u.id }, include: { product: true }, orderBy: { createdAt: 'desc' } });
  }
  @Put('users/me/favorites/:productId') async fav(@CurrentUser() u: AuthUser, @Param('productId') productId: string) {
    await this.prisma.favorite.upsert({ where: { userId_productId: { userId: u.id, productId } }, update: {}, create: { userId: u.id, productId } });
    return { success: true };
  }
  @Delete('users/me/favorites/:productId') async unfav(@CurrentUser() u: AuthUser, @Param('productId') productId: string) {
    await this.prisma.favorite.deleteMany({ where: { userId: u.id, productId } }); return { success: true };
  }
  @Post('users/me/device-token') async token(@CurrentUser() u: AuthUser, @Body() d: DeviceTokenDto) {
    await this.prisma.deviceToken.upsert({ where: { token: d.token }, update: { userId: u.id, platform: d.platform }, create: { userId: u.id, token: d.token, platform: d.platform } });
    return { success: true };
  }
  @Post('users/me/device-token/remove') async rmToken(@CurrentUser() u: AuthUser, @Body() d: DeviceTokenDto) {
    await this.prisma.deviceToken.deleteMany({ where: { token: d.token, userId: u.id } }); return { success: true };
  }

  // ---------- admin: customers ----------
  @Get('customers') @RequirePermissions('customers.view', 'customers.manage')
  async customers(@Query('q') q?: string, @Query('page') page = '1') {
    const where = { type: 'CUSTOMER' as const, ...(q ? { OR: [{ fullName: { contains: q, mode: 'insensitive' as const } }, { email: { contains: q, mode: 'insensitive' as const } }, { phone: { contains: q } }] } : {}) };
    const [items, total] = await Promise.all([
      this.prisma.user.findMany({ where, select: { ...safe, _count: { select: { orders: true } } }, orderBy: { createdAt: 'desc' }, take: 25, skip: (Math.max(1, +page) - 1) * 25 }),
      this.prisma.user.count({ where }),
    ]);
    return { items, total };
  }
  @Get('customers/:id') @RequirePermissions('customers.view', 'customers.manage')
  async customer(@Param('id') id: string) {
    const c = await this.prisma.user.findFirst({ where: { id, type: 'CUSTOMER' }, select: { ...safe, addresses: true, orders: { orderBy: { createdAt: 'desc' }, take: 20, select: { id: true, orderNumber: true, status: true, total: true, createdAt: true } } } });
    if (!c) throw new NotFoundException(); return c;
  }
  @Patch('customers/:id/status') @RequirePermissions('customers.manage')
  async setStatus(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: StatusDto) {
    const target = await this.prisma.user.findFirst({ where: { id, type: 'CUSTOMER' } });
    if (!target) throw new NotFoundException();
    await this.prisma.user.update({ where: { id }, data: { status: d.status } });
    if (d.status !== 'ACTIVE') await this.prisma.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
    await this.log.log(u.id, `customer.${d.status.toLowerCase()}`, 'User', id);
    return { success: true };
  }

  // ---------- admin: staff ----------
  @Get('staff') @RequirePermissions('staff.manage')
  staff() {
    return this.prisma.user.findMany({ where: { type: 'STAFF' }, select: { ...safe, roles: { select: { role: { select: { name: true } } } } }, orderBy: { createdAt: 'desc' } });
  }
  @Get('staff/drivers') @RequirePermissions('deliveries.manage', 'orders.manage')
  drivers() {
    return this.prisma.user.findMany({ where: { type: 'STAFF', status: 'ACTIVE', roles: { some: { role: { name: 'DELIVERY_STAFF' } } } }, select: { id: true, fullName: true, phone: true } });
  }
  @Post('staff') @RequirePermissions('staff.manage')
  async createStaff(@CurrentUser() u: AuthUser, @Body() d: StaffDto) {
    const roles = await this.prisma.role.findMany({ where: { name: { in: d.roles } } });
    if (roles.length !== d.roles.length) throw new BadRequestException('Unknown role');
    if (roles.some((r) => r.name === 'SUPER_ADMIN') && !u.roles.includes('SUPER_ADMIN')) throw new BadRequestException('Only a Super Admin can create Super Admins');
    const dup = await this.prisma.user.findFirst({ where: { OR: [{ email: d.email.toLowerCase() }, { phone: d.phone }] } });
    if (dup) throw new BadRequestException('Email or phone already exists');
    const created = await this.prisma.user.create({
      data: { fullName: d.fullName, email: d.email.toLowerCase(), phone: d.phone, type: 'STAFF', passwordHash: await bcrypt.hash(d.password, 12), roles: { create: roles.map((r) => ({ roleId: r.id })) } },
      select: safe,
    });
    await this.log.log(u.id, 'staff.create', 'User', created.id, { roles: d.roles });
    return created;
  }
  @Patch('staff/:id') @RequirePermissions('staff.manage')
  async updateStaff(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: StaffUpdateDto) {
    const target = await this.prisma.user.findFirst({ where: { id, type: 'STAFF' }, include: { roles: { include: { role: true } } } });
    if (!target) throw new NotFoundException();
    if (target.roles.some((r) => r.role.name === 'SUPER_ADMIN') && !u.roles.includes('SUPER_ADMIN')) throw new BadRequestException('Cannot modify a Super Admin');
    if (id === u.id && d.status === 'DEACTIVATED') throw new BadRequestException('You cannot deactivate yourself');
    const data: Record<string, unknown> = {};
    if (d.fullName) data.fullName = d.fullName;
    if (d.status) data.status = d.status;
    if (d.password) data.passwordHash = await bcrypt.hash(d.password, 12);
    if (d.roles) {
      const roles = await this.prisma.role.findMany({ where: { name: { in: d.roles } } });
      if (roles.some((r) => r.name === 'SUPER_ADMIN') && !u.roles.includes('SUPER_ADMIN')) throw new BadRequestException('Only a Super Admin can grant Super Admin');
      data.roles = { deleteMany: {}, create: roles.map((r) => ({ roleId: r.id })) };
    }
    await this.prisma.user.update({ where: { id }, data });
    if (d.status === 'DEACTIVATED') await this.prisma.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
    await this.log.log(u.id, 'staff.update', 'User', id, { fields: Object.keys(d) });
    return { success: true };
  }
}
