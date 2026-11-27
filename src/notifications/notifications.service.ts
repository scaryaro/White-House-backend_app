import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService, RealtimeBus } from '../common/common.module';

@Injectable()
export class NotificationsService {
  private logger = new Logger('Push');
  constructor(private prisma: PrismaService, private bus: RealtimeBus) {}

  /** Stores an in-app notification, emits it over Socket.IO and sends an Expo push. */
  async notify(userId: string, title: string, body: string, data?: Prisma.InputJsonValue) {
    const n = await this.prisma.notification.create({ data: { userId, title, body, data } });
    this.bus.toUser(userId, 'notification', n);
    await this.push([userId], title, body, data as Record<string, unknown> | undefined);
    return n;
  }

  async notifyMany(userIds: string[], title: string, body: string, data?: Prisma.InputJsonValue) {
    if (!userIds.length) return 0;
    await this.prisma.notification.createMany({ data: userIds.map((userId) => ({ userId, title, body, data })) });
    userIds.forEach((id) => this.bus.toUser(id, 'notification:new', { title, body }));
    await this.push(userIds, title, body, data as Record<string, unknown> | undefined);
    return userIds.length;
  }

  async push(userIds: string[], title: string, body: string, data?: Record<string, unknown>) {
    const tokens = await this.prisma.deviceToken.findMany({ where: { userId: { in: userIds } } });
    const messages = tokens.filter((t) => t.token.startsWith('ExponentPushToken')).map((t) => ({ to: t.token, title, body, data, sound: 'default' }));
    for (let i = 0; i < messages.length; i += 100) {
      try {
        await fetch('https://exp.host/--/api/v2/push/send', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(messages.slice(i, i + 100)),
        });
      } catch (e) { this.logger.warn(`Expo push failed: ${(e as Error).message}`); }
    }
  }
}
