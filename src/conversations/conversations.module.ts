import { BadRequestException, Body, Controller, ForbiddenException, Get, Injectable, Module, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString } from 'class-validator';
import { PrismaService } from '../common/common.module';
import { AuthUser, CurrentUser, RequirePermissions, can } from '../common/decorators';

class SendDto { @IsOptional() @IsString() body?: string; @IsOptional() @IsString() attachmentUrl?: string; }
class AssignDto { @IsString() staffId: string; }
class StatusDto { @IsIn(['OPEN', 'ARCHIVED', 'BLOCKED']) status: 'OPEN' | 'ARCHIVED' | 'BLOCKED'; }

@Injectable()
export class ConversationsService {
  constructor(private prisma: PrismaService) {}

  async forCustomer(userId: string) {
    const c = await this.prisma.conversation.upsert({
      where: { customerId: userId }, update: {},
      create: { customerId: userId, participants: { create: { userId } } },
    });
    return c;
  }

  /** Customers may only touch their own conversation; staff need chat/call permission. */
  async assertAccess(user: AuthUser, conversationId: string) {
    const c = await this.prisma.conversation.findUnique({ where: { id: conversationId } });
    if (!c) throw new NotFoundException('Conversation not found');
    if (user.type === 'CUSTOMER') { if (c.customerId !== user.id) throw new ForbiddenException(); }
    else if (!can(user, 'support.chat', 'support.calls')) throw new ForbiddenException();
    return c;
  }

  async messages(user: AuthUser, id: string, before?: string) {
    await this.assertAccess(user, id);
    const rows = await this.prisma.message.findMany({
      where: { conversationId: id, ...(before ? { createdAt: { lt: new Date(before) } } : {}) },
      orderBy: { createdAt: 'desc' }, take: 50, include: { sender: { select: { id: true, fullName: true, type: true } } },
    });
    return rows.reverse();
  }

  async send(user: AuthUser, id: string, d: SendDto) {
    const c = await this.assertAccess(user, id);
    if (!d.body?.trim() && !d.attachmentUrl) throw new BadRequestException('Message is empty');
    if ((d.body?.length ?? 0) > 2000) throw new BadRequestException('Message too long');
    if (user.type === 'CUSTOMER') {
      if (c.status === 'BLOCKED') throw new ForbiddenException('You can no longer send messages');
      const s = await this.prisma.restaurantSettings.findFirst();
      if (s && !s.supportChatEnabled) throw new ForbiddenException('Support chat is currently unavailable');
    }
    const [message] = await this.prisma.$transaction([
      this.prisma.message.create({
        data: { conversationId: id, senderId: user.id, body: d.body?.trim(), attachmentUrl: d.attachmentUrl, type: d.attachmentUrl ? 'IMAGE' : 'TEXT' },
        include: { sender: { select: { id: true, fullName: true, type: true } } },
      }),
      this.prisma.conversation.update({ where: { id }, data: { lastMessageAt: new Date(), ...(c.status === 'ARCHIVED' && user.type === 'CUSTOMER' ? { status: 'OPEN' } : {}) } }),
    ]);
    return { message, conversation: c };
  }

  async markRead(user: AuthUser, id: string) {
    await this.assertAccess(user, id);
    const readAt = new Date();
    const r = await this.prisma.message.updateMany({ where: { conversationId: id, senderId: { not: user.id }, readAt: null }, data: { readAt } });
    return { count: r.count, readAt };
  }

  async unreadFor(user: AuthUser) {
    if (user.type === 'CUSTOMER') return this.prisma.message.count({ where: { conversation: { customerId: user.id }, senderId: { not: user.id }, readAt: null } });
    return this.prisma.message.count({ where: { sender: { type: 'CUSTOMER' }, readAt: null } });
  }
}

@ApiTags('conversations')
@Controller('conversations')
export class ConversationsController {
  constructor(private svc: ConversationsService, private prisma: PrismaService) {}

  @Get('mine') mine(@CurrentUser() u: AuthUser) { return this.svc.forCustomer(u.id); }
  @Get('unread-count') async unread(@CurrentUser() u: AuthUser) { return { count: await this.svc.unreadFor(u) }; }

  @Get() @RequirePermissions('support.chat')
  async list(@Query('status') status?: string) {
    const convs = await this.prisma.conversation.findMany({
      where: { status: (status as never) ?? 'OPEN' }, orderBy: { lastMessageAt: 'desc' }, take: 100,
      include: { assignedTo: { select: { id: true, fullName: true } }, messages: { orderBy: { createdAt: 'desc' }, take: 1 } },
    });
    const customers = await this.prisma.user.findMany({ where: { id: { in: convs.map((c) => c.customerId) } }, select: { id: true, fullName: true, phone: true, avatarUrl: true } });
    const unread = await this.prisma.message.groupBy({ by: ['conversationId'], where: { conversationId: { in: convs.map((c) => c.id) }, readAt: null, sender: { type: 'CUSTOMER' } }, _count: true });
    return convs.map((c) => ({
      id: c.id, status: c.status, lastMessageAt: c.lastMessageAt, assignedTo: c.assignedTo, lastMessage: c.messages[0] ?? null,
      customer: customers.find((x) => x.id === c.customerId), unread: unread.find((x) => x.conversationId === c.id)?._count ?? 0,
    }));
  }
  @Get(':id/messages') messages(@CurrentUser() u: AuthUser, @Param('id') id: string, @Query('before') before?: string) { return this.svc.messages(u, id, before); }
  @Post(':id/messages') async send(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: SendDto) { return (await this.svc.send(u, id, d)).message; }
  @Post(':id/read') read(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.markRead(u, id); }

  @Patch(':id/assign') @RequirePermissions('support.chat')
  async assign(@Param('id') id: string, @Body() d: AssignDto) {
    const staff = await this.prisma.user.findFirst({ where: { id: d.staffId, type: 'STAFF', status: 'ACTIVE' } });
    if (!staff) throw new BadRequestException('Staff member not found');
    return this.prisma.conversation.update({ where: { id }, data: { assignedToId: staff.id } });
  }
  @Patch(':id/status') @RequirePermissions('support.chat')
  setStatus(@Param('id') id: string, @Body() d: StatusDto) { return this.prisma.conversation.update({ where: { id }, data: { status: d.status } }); }
}
@Module({ controllers: [ConversationsController], providers: [ConversationsService], exports: [ConversationsService] })
export class ConversationsModule {}
