import { BadRequestException, Body, Controller, Get, Module, Param, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IsArray } from 'class-validator';
import { ActivityLogService, PrismaService } from '../common/common.module';
import { AuthUser, CurrentUser, RequirePermissions } from '../common/decorators';

class SetPermsDto { @IsArray() permissions: string[]; }

@ApiTags('roles')
@Controller()
export class RolesController {
  constructor(private prisma: PrismaService, private log: ActivityLogService) {}
  @Get('roles') @RequirePermissions('staff.manage')
  roles() { return this.prisma.role.findMany({ include: { permissions: { include: { permission: true } } }, orderBy: { name: 'asc' } }); }
  @Get('permissions') @RequirePermissions('staff.manage')
  permissions() { return this.prisma.permission.findMany({ orderBy: { key: 'asc' } }); }
  @Put('roles/:id/permissions') @RequirePermissions('staff.manage')
  async set(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: SetPermsDto) {
    const role = await this.prisma.role.findUnique({ where: { id } });
    if (!role) throw new BadRequestException('Role not found');
    if (role.name === 'SUPER_ADMIN') throw new BadRequestException('Super Admin permissions are fixed');
    const perms = await this.prisma.permission.findMany({ where: { key: { in: d.permissions } } });
    await this.prisma.$transaction([
      this.prisma.rolePermission.deleteMany({ where: { roleId: id } }),
      this.prisma.rolePermission.createMany({ data: perms.map((p) => ({ roleId: id, permissionId: p.id })) }),
    ]);
    await this.log.log(u.id, 'role.permissions', 'Role', id, { permissions: d.permissions });
    return { success: true };
  }
}
@Module({ controllers: [RolesController] })
export class RolesModule {}
