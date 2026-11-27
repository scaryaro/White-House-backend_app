import { Body, Controller, Get, Param, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IsArray, IsIn, IsOptional, IsString } from 'class-validator';
import { NotificationsService } from './notifications.service';
import { AuthUser, CurrentUser, RequirePermissions } from '../common/decorators';
import { ActivityLogService, PrismaService } from '../common/common.module';

class BroadcastDto {
  @IsString() title: string;
  @IsString() body: string;
  @IsIn(['ALL', 'SELECTED', 'RECENT_CUSTOMERS']) audience: 'ALL' | 'SELECTED' | 'RECENT_CUSTOMERS';
  @IsOptional() @IsArray() userIds?: string[];
}

@ApiTags('notifications')
@Controller('notifications')
export class NotificationsController {
  constructor(private svc: NotificationsService, private prisma: PrismaService, private log: ActivityLogService) {}

  @Get() mine(@CurrentUser() u: AuthUser) {
    return this.prisma.notification.findMany({ where: { userId: u.id }, orderBy: { createdAt: 'desc' }, take: 100 });
  }
  @Get('unread-count') async unread(@CurrentUser() u: AuthUser) {
    return { count: await this.prisma.notification.count({ where: { userId: u.id, readAt: null } }) };
  }
  @Patch('read-all') async readAll(@CurrentUser() u: AuthUser) {
    await this.prisma.notification.updateMany({ where: { userId: u.id, readAt: null }, data: { readAt: new Date() } });
    return { success: true };
  }
  @Patch(':id/read') async read(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    await this.prisma.notification.updateMany({ where: { id, userId: u.id }, data: { readAt: new Date() } });
    return { success: true };
  }
  @Post('broadcast') @RequirePermissions('notifications.send')
  async broadcast(@CurrentUser() u: AuthUser, @Body() d: BroadcastDto) {
    let ids: string[] = [];
    if (d.audience === 'SELECTED') ids = d.userIds ?? [];
    else if (d.audience === 'RECENT_CUSTOMERS') {
      const rows = await this.prisma.order.findMany({ where: { createdAt: { gte: new Date(Date.now() - 30 * 864e5) } }, select: { customerId: true }, distinct: ['customerId'] });
      ids = rows.map((r) => r.customerId);
    } else ids = (await this.prisma.user.findMany({ where: { type: 'CUSTOMER', status: 'ACTIVE' }, select: { id: true } })).map((x) => x.id);
    const sent = await this.svc.notifyMany(ids, d.title, d.body, { kind: 'broadcast' });
    await this.log.log(u.id, 'notification.broadcast', 'Notification', undefined, { audience: d.audience, sent });
    return { sent };
  }
}
