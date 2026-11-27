import { Global, Injectable, Logger, Module } from '@nestjs/common';
import { PrismaClient, Prisma } from '@prisma/client';
import * as nodemailer from 'nodemailer';
import type { Server } from 'socket.io';

@Injectable()
export class PrismaService extends PrismaClient {
  async onModuleInit() { await this.$connect(); }
}

/** Lets any service emit socket events without depending on the gateway. */
@Injectable()
export class RealtimeBus {
  server?: Server;
  toUser(userId: string, event: string, payload: unknown) { this.server?.to(`user:${userId}`).emit(event, payload); }
  toStaff(event: string, payload: unknown) { this.server?.to('staff').emit(event, payload); }
  toRoom(room: string, event: string, payload: unknown) { this.server?.to(room).emit(event, payload); }
}

@Injectable()
export class ActivityLogService {
  constructor(private prisma: PrismaService) {}
  log(actorId: string | undefined, action: string, entity?: string, entityId?: string, metadata?: Prisma.InputJsonValue) {
    return this.prisma.adminActivityLog.create({ data: { actorId, action, entity, entityId, metadata } }).catch(() => undefined);
  }
}

@Injectable()
export class MailService {
  private logger = new Logger('Mail');
  private transport = process.env.SMTP_HOST
    ? nodemailer.createTransport({
        host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT || 587),
        auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD } : undefined,
      })
    : null;
  async send(to: string, subject: string, text: string) {
    if (!this.transport) { this.logger.warn(`SMTP not configured. Email to ${to}: ${subject}\n${text}`); return; }
    await this.transport.sendMail({ from: process.env.MAIL_FROM, to, subject, text });
  }
}

@Global()
@Module({ providers: [PrismaService, RealtimeBus, ActivityLogService, MailService], exports: [PrismaService, RealtimeBus, ActivityLogService, MailService] })
export class CommonModule {}
