import { Controller, Get, Injectable, Module, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { PrismaService } from '../common/common.module';
import { RequirePermissions } from '../common/decorators';

@Injectable()
export class CallsService {
  constructor(private prisma: PrismaService) {}
  iceServers() {
    const servers: { urls: string | string[]; username?: string; credential?: string }[] = [{ urls: process.env.STUN_SERVER_URL || 'stun:stun.l.google.com:19302' }];
    if (process.env.TURN_SERVER_URL) servers.push({ urls: process.env.TURN_SERVER_URL, username: process.env.TURN_USERNAME, credential: process.env.TURN_PASSWORD });
    return servers;
  }
  get(id: string) { return this.prisma.callSession.findUnique({ where: { id } }); }
}

@ApiTags('calls')
@Controller('calls')
export class CallsController {
  constructor(private svc: CallsService, private prisma: PrismaService) {}
  /** Any authenticated user: needed to configure RTCPeerConnection. */
  @Get('ice-servers') ice() { return { iceServers: this.svc.iceServers() }; }
  @Get() @RequirePermissions('support.calls')
  async history(@Query('status') status?: string) {
    const calls = await this.prisma.callSession.findMany({ where: status ? { status: status as never } : {}, orderBy: { startedAt: 'desc' }, take: 100, include: { conversation: { select: { customerId: true } } } });
    const users = await this.prisma.user.findMany({ where: { id: { in: calls.flatMap((c) => [c.callerId, c.calleeId].filter(Boolean) as string[]) } }, select: { id: true, fullName: true, type: true } });
    return calls.map((c) => ({ ...c, caller: users.find((u) => u.id === c.callerId), callee: users.find((u) => u.id === c.calleeId) }));
  }
}
@Module({ controllers: [CallsController], providers: [CallsService], exports: [CallsService] })
export class CallsModule {}
