import { Global, Injectable, Logger, Module, UnauthorizedException } from '@nestjs/common';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { ConnectedSocket, MessageBody, OnGatewayConnection, OnGatewayDisconnect, OnGatewayInit, SubscribeMessage, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { PrismaService, RealtimeBus } from '../common/common.module';
import { AuthUser, can } from '../common/decorators';
import { loadAuthUser } from '../common/jwt.strategy';
import { ConversationsModule, ConversationsService } from '../conversations/conversations.module';
import { CallsModule } from '../calls/calls.module';
import { NotificationsService } from '../notifications/notifications.service';

type S = Socket & { data: { user: AuthUser } };
const RING_TIMEOUT_MS = 45_000;

@WebSocketGateway({ cors: { origin: true, credentials: true } })
export class RealtimeGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer() server: Server;
  private logger = new Logger('Realtime');
  private online = new Map<string, number>();
  private ringTimers = new Map<string, NodeJS.Timeout>();

  constructor(private jwt: JwtService, private prisma: PrismaService, private bus: RealtimeBus, private convs: ConversationsService, private notif: NotificationsService) {}

  afterInit(server: Server) { this.bus.server = server; }

  async handleConnection(client: S) {
    try {
      const token = (client.handshake.auth?.token as string) || '';
      const payload = await this.jwt.verifyAsync<{ sub: string }>(token, { secret: process.env.JWT_ACCESS_SECRET || 'dev-access' });
      const user = await loadAuthUser(this.prisma, payload.sub);
      client.data.user = user;
      client.join(`user:${user.id}`);
      if (user.type === 'STAFF') {
        client.join('staff');
        if (can(user, 'support.chat')) client.join('support-chat');
        if (can(user, 'support.calls')) client.join('support-calls');
      } else {
        const conv = await this.convs.forCustomer(user.id);
        client.join(`conversation:${conv.id}`);
      }
      this.online.set(user.id, (this.online.get(user.id) ?? 0) + 1);
      this.bus.toRoom('support-chat', 'presence', { userId: user.id, online: true });
      if (user.type === 'STAFF') this.broadcastSupportAvailability();
      client.emit('ready', { userId: user.id });
    } catch {
      client.emit('auth:error', 'Unauthorized');
      client.disconnect(true);
    }
  }

  async handleDisconnect(client: S) {
    const u = client.data?.user; if (!u) return;
    const n = (this.online.get(u.id) ?? 1) - 1;
    if (n <= 0) {
      this.online.delete(u.id);
      await this.prisma.user.update({ where: { id: u.id }, data: { lastSeenAt: new Date() } }).catch(() => undefined);
      this.bus.toRoom('support-chat', 'presence', { userId: u.id, online: false });
      if (u.type === 'CUSTOMER') this.bus.toUser(u.id, 'noop', {});
      if (u.type === 'STAFF') this.broadcastSupportAvailability();
    } else this.online.set(u.id, n);
  }

  private async supportOnline() {
    const sockets = await this.server.in('support-chat').fetchSockets();
    return sockets.length > 0;
  }
  private async broadcastSupportAvailability() { this.server.emit('support:availability', { online: await this.supportOnline() }); }

  // ------------------------------ chat ------------------------------
  @SubscribeMessage('chat:join')
  async join(@ConnectedSocket() c: S, @MessageBody() d: { conversationId: string }) {
    await this.convs.assertAccess(c.data.user, d.conversationId);
    c.join(`conversation:${d.conversationId}`);
    return { ok: true };
  }

  @SubscribeMessage('chat:send')
  async send(@ConnectedSocket() c: S, @MessageBody() d: { conversationId: string; body?: string; attachmentUrl?: string; clientId?: string }) {
    try {
      const u = c.data.user;
      const { message, conversation } = await this.convs.send(u, d.conversationId, d);
      const payload = { ...message, clientId: d.clientId };
      if (u.type === 'STAFF') c.join(`conversation:${d.conversationId}`);
      this.server.to(`conversation:${d.conversationId}`).emit('chat:message', payload);
      this.server.to('support-chat').emit('chat:message', payload);
      if (u.type === 'CUSTOMER') {
        this.server.to('support-chat').emit('chat:new', { conversationId: d.conversationId, from: u.fullName, preview: message.body ?? 'Photo' });
      } else if (!this.online.has(conversation.customerId)) {
        await this.notif.push([conversation.customerId], 'White House Support', message.body ?? 'Sent you a photo', { kind: 'chat', conversationId: d.conversationId });
      }
      return { ok: true, id: message.id };
    } catch (e) { return { ok: false, error: (e as Error).message }; }
  }

  @SubscribeMessage('chat:typing')
  async typing(@ConnectedSocket() c: S, @MessageBody() d: { conversationId: string; typing: boolean }) {
    await this.convs.assertAccess(c.data.user, d.conversationId);
    c.to(`conversation:${d.conversationId}`).to('support-chat').emit('chat:typing', { conversationId: d.conversationId, userId: c.data.user.id, typing: d.typing });
  }

  @SubscribeMessage('chat:read')
  async read(@ConnectedSocket() c: S, @MessageBody() d: { conversationId: string }) {
    const r = await this.convs.markRead(c.data.user, d.conversationId);
    this.server.to(`conversation:${d.conversationId}`).to('support-chat').emit('chat:read', { conversationId: d.conversationId, readerId: c.data.user.id, readAt: r.readAt });
    return { ok: true };
  }

  @SubscribeMessage('support:status')
  async supportStatus() { return { online: await this.supportOnline() }; }

  // ------------------------------ calls (signaling only; media is WebRTC) ------------------------------
  @SubscribeMessage('call:start')
  async callStart(@ConnectedSocket() c: S, @MessageBody() d: { conversationId: string; type: 'VOICE' }) {
    const u = c.data.user;
    try {
      const conv = await this.convs.assertAccess(u, d.conversationId);
      if (u.type === 'STAFF' && !can(u, 'support.calls')) return { ok: false, error: 'Not permitted' };
      if (d.type !== 'VOICE') return { ok: false, error: 'Only voice calls are supported' };
      const settings = await this.prisma.restaurantSettings.findFirst();
      if (u.type === 'CUSTOMER') {
        if (conv.status === 'BLOCKED') return { ok: false, error: 'Calls unavailable' };
        if (settings && !settings.supportCallEnabled) return { ok: false, error: 'Calls are currently unavailable' };
      }
      const call = await this.prisma.callSession.create({
        data: { conversationId: conv.id, callerId: u.id, calleeId: u.type === 'STAFF' ? conv.customerId : null, type: d.type },
      });
      const payload = { callId: call.id, conversationId: conv.id, type: d.type, from: { id: u.id, name: u.fullName, role: u.type } };
      if (u.type === 'CUSTOMER') {
        const target = conv.assignedToId ? this.server.to(`user:${conv.assignedToId}`) : this.server.to('support-calls');
        const avail = (await this.server.in('support-calls').fetchSockets()).length;
        if (avail === 0) { await this.finish(call.id, 'MISSED'); return { ok: false, error: 'No support agent is online right now. Please send a message instead.' }; }
        target.emit('call:incoming', payload);
        if (conv.assignedToId) this.server.to('support-calls').emit('call:incoming', payload);
      } else {
        if (!this.online.has(conv.customerId)) { await this.finish(call.id, 'MISSED'); return { ok: false, error: 'Customer is offline' }; }
        this.bus.toUser(conv.customerId, 'call:incoming', payload);
        await this.notif.push([conv.customerId], 'Incoming call', 'White House is calling you', { kind: 'call', callId: call.id });
      }
      this.ringTimers.set(call.id, setTimeout(() => this.finish(call.id, 'MISSED'), RING_TIMEOUT_MS));
      return { ok: true, callId: call.id };
    } catch (e) { return { ok: false, error: (e as Error).message }; }
  }

  @SubscribeMessage('call:accept')
  async callAccept(@ConnectedSocket() c: S, @MessageBody() d: { callId: string }) {
    const u = c.data.user;
    const call = await this.prisma.callSession.findUnique({ where: { id: d.callId }, include: { conversation: true } });
    if (!call || call.status !== 'RINGING' || call.callerId === u.id) return { ok: false, error: 'Call is no longer available' };
    if (!this.isParticipantOrStaff(u, call.conversation.customerId, call.calleeId)) return { ok: false, error: 'Not permitted' };
    clearTimeout(this.ringTimers.get(d.callId)); this.ringTimers.delete(d.callId);
    await this.prisma.callSession.update({ where: { id: d.callId }, data: { status: 'ACCEPTED', answeredAt: new Date(), calleeId: u.id } });
    this.bus.toUser(call.callerId, 'call:accepted', { callId: d.callId, by: u.id });
    this.server.to('support-calls').emit('call:taken', { callId: d.callId, by: u.id });
    return { ok: true };
  }

  @SubscribeMessage('call:reject')
  async callReject(@ConnectedSocket() c: S, @MessageBody() d: { callId: string }) {
    const call = await this.prisma.callSession.findUnique({ where: { id: d.callId }, include: { conversation: true } });
    if (!call || call.status !== 'RINGING' || !this.isParticipantOrStaff(c.data.user, call.conversation.customerId, call.calleeId)) return { ok: false };
    await this.finish(d.callId, 'REJECTED');
    return { ok: true };
  }

  @SubscribeMessage('call:end')
  async callEnd(@ConnectedSocket() c: S, @MessageBody() d: { callId: string }) {
    const call = await this.prisma.callSession.findUnique({ where: { id: d.callId }, include: { conversation: true } });
    if (!call || !['RINGING', 'ACCEPTED'].includes(call.status)) return { ok: true };
    const u = c.data.user;
    if (call.callerId !== u.id && !this.isParticipantOrStaff(u, call.conversation.customerId, call.calleeId)) return { ok: false };
    await this.finish(d.callId, call.status === 'RINGING' && call.callerId === u.id ? 'MISSED' : 'ENDED');
    return { ok: true };
  }

  /** Relays SDP offers/answers and ICE candidates between the two call participants only. */
  @SubscribeMessage('call:signal')
  async signal(@ConnectedSocket() c: S, @MessageBody() d: { callId: string; data: unknown }) {
    const u = c.data.user;
    const call = await this.prisma.callSession.findUnique({ where: { id: d.callId } });
    if (!call || call.status !== 'ACCEPTED') return { ok: false };
    const peer = call.callerId === u.id ? call.calleeId : call.calleeId === u.id ? call.callerId : null;
    if (!peer) return { ok: false };
    this.bus.toUser(peer, 'call:signal', { callId: d.callId, data: d.data });
    return { ok: true };
  }

  private isParticipantOrStaff(u: AuthUser, customerId: string, calleeId: string | null) {
    if (u.type === 'CUSTOMER') return u.id === customerId;
    return can(u, 'support.calls') || u.id === calleeId;
  }

  private async finish(callId: string, status: 'MISSED' | 'REJECTED' | 'ENDED' | 'FAILED') {
    clearTimeout(this.ringTimers.get(callId)); this.ringTimers.delete(callId);
    const call = await this.prisma.callSession.findUnique({ where: { id: callId }, include: { conversation: true } });
    if (!call || !['RINGING', 'ACCEPTED'].includes(call.status)) return;
    const endedAt = new Date();
    const durationSeconds = call.answeredAt ? Math.round((endedAt.getTime() - call.answeredAt.getTime()) / 1000) : null;
    await this.prisma.callSession.update({ where: { id: callId }, data: { status, endedAt, durationSeconds } });
    const payload = { callId, status, durationSeconds };
    this.bus.toUser(call.callerId, 'call:ended', payload);
    this.bus.toUser(call.conversation.customerId, 'call:ended', payload);
    if (call.calleeId) this.bus.toUser(call.calleeId, 'call:ended', payload);
    this.server.to('support-calls').emit('call:ended', payload);
    if (status === 'MISSED' && call.callerId === call.conversation.customerId) this.server.to('support-calls').emit('call:missed', payload);
  }
}

@Global()
@Module({ imports: [JwtModule.register({}), ConversationsModule, CallsModule], providers: [RealtimeGateway], exports: [RealtimeGateway] })
export class RealtimeModule {}
