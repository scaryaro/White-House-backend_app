import { BadRequestException, Body, Controller, ForbiddenException, Get, Injectable, Module, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUrl, MinLength } from 'class-validator';
import { OrderStatus, PaymentStatus, Prisma } from '@prisma/client';
import { randomInt } from 'crypto';
import { ActivityLogService, PrismaService, RealtimeBus } from '../common/common.module';
import { AuthUser, CurrentUser, RequirePermissions, can } from '../common/decorators';
import { CartsModule, cartInclude, priceItem } from '../carts/carts.module';
import { NotificationsService } from '../notifications/notifications.service';

class PlaceOrderDto {
  @IsString() @MinLength(2) customerName: string;
  @IsString() @MinLength(7) customerPhone: string;
  @IsIn(['DELIVERY', 'PICKUP']) fulfillment: 'DELIVERY' | 'PICKUP';
  @IsOptional() @IsString() deliveryAddress?: string;
  @IsOptional() @IsString() deliveryInstructions?: string;
  @IsOptional() @IsString() zoneId?: string;
  @IsOptional() @IsString() notes?: string;
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true }) paymentProofUrl: string;
}
class StatusDto {
  @IsIn(['ACCEPTED', 'PREPARING', 'READY_FOR_PICKUP', 'OUT_FOR_DELIVERY', 'DELIVERED', 'REJECTED', 'CANCELLED']) status: OrderStatus;
  @IsOptional() @IsString() reason?: string;
}
class NotesDto { @IsString() internalNotes: string; }
class AssignDto { @IsString() driverId: string; }
class PaymentProofDto { @IsUrl({ protocols: ['http', 'https'], require_protocol: true }) paymentProofUrl: string; }
class PaymentReviewDto {
  @IsIn(['APPROVED', 'REJECTED']) status: Extract<PaymentStatus, 'APPROVED' | 'REJECTED'>;
  @IsOptional() @IsString() reason?: string;
}

const TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  PENDING: ['ACCEPTED', 'REJECTED', 'CANCELLED'],
  ACCEPTED: ['PREPARING', 'CANCELLED'],
  PREPARING: ['READY_FOR_PICKUP', 'OUT_FOR_DELIVERY', 'CANCELLED'],
  READY_FOR_PICKUP: ['OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'],
  OUT_FOR_DELIVERY: ['DELIVERED', 'CANCELLED'],
  DELIVERED: [], REJECTED: [], CANCELLED: [],
};
const LABEL: Record<OrderStatus, string> = {
  PENDING: 'received', ACCEPTED: 'accepted', PREPARING: 'being prepared', READY_FOR_PICKUP: 'ready for pickup',
  OUT_FOR_DELIVERY: 'out for delivery', DELIVERED: 'completed', REJECTED: 'rejected', CANCELLED: 'cancelled',
};
const orderInclude = { items: true, delivery: { include: { driver: { select: { id: true, fullName: true, phone: true } } } }, history: { orderBy: { createdAt: 'asc' as const } } };
const ORDER_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

@Injectable()
export class OrdersService {
  constructor(private prisma: PrismaService, private bus: RealtimeBus, private notif: NotificationsService, private log: ActivityLogService) {}

  private nextOrderCode() {
    const code = Array.from({ length: 8 }, () => ORDER_CODE_ALPHABET[randomInt(ORDER_CODE_ALPHABET.length)]).join('');
    return `WH-${code}`;
  }

  private isOrderNumberCollision(error: unknown) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') return false;
    const target = error.meta?.target;
    return Array.isArray(target) ? target.includes('orderNumber') : String(target ?? '').toLowerCase().includes('ordernumber');
  }

  async place(userId: string, d: PlaceOrderDto) {
    const settings = await this.prisma.restaurantSettings.findFirst();
    if (!settings || settings.status !== 'OPEN') throw new BadRequestException(settings?.statusMessage || 'The restaurant is not accepting orders right now');
    if (!settings.paymentBankName?.trim() || !settings.paymentAccountName?.trim() || !settings.paymentAccountNumber?.trim()) {
      throw new BadRequestException('The restaurant has not configured its transfer account yet. Please contact the restaurant.');
    }
    if (!d.paymentProofUrl?.trim()) throw new BadRequestException('Upload your payment receipt before placing the order');
    if (d.fulfillment === 'DELIVERY' && !settings.deliveryEnabled) throw new BadRequestException('Delivery is currently unavailable');
    if (d.fulfillment === 'PICKUP' && !settings.pickupEnabled) throw new BadRequestException('Pickup is currently unavailable');
    if (d.fulfillment === 'DELIVERY' && !d.deliveryAddress?.trim()) throw new BadRequestException('Delivery address is required');

    const cart = await this.prisma.cart.findUnique({ where: { userId }, include: cartInclude });
    if (!cart || cart.items.length === 0) throw new BadRequestException('Your cart is empty');
    const bad = cart.items.find((i) => !i.product.isAvailable || i.product.isArchived);
    if (bad) throw new BadRequestException(`${bad.product.name} is no longer available. Please remove it from your cart.`);

    let fee = new Prisma.Decimal(0);
    if (d.fulfillment === 'DELIVERY') {
      fee = settings.deliveryFee;
      if (d.zoneId) {
        const zone = await this.prisma.deliveryZone.findFirst({ where: { id: d.zoneId, isActive: true } });
        if (!zone) throw new BadRequestException('Invalid delivery zone');
        fee = zone.fee;
      }
    }
    const lines = cart.items.map((i) => ({ i, p: priceItem(i) }));
    const subtotal = lines.reduce((s, l) => s.plus(l.p.line), new Prisma.Decimal(0));
    if (subtotal.lt(settings.minimumOrderValue)) throw new BadRequestException(`Minimum order is ₦${settings.minimumOrderValue}`);
    const total = subtotal.plus(fee);

    const createOrder = (orderNumber: string) => this.prisma.$transaction(async (tx) => {
      const created = await tx.order.create({
        data: {
          orderNumber, customerId: userId, customerName: d.customerName, customerPhone: d.customerPhone,
          fulfillment: d.fulfillment, deliveryAddress: d.fulfillment === 'DELIVERY' ? d.deliveryAddress : null,
          deliveryInstructions: d.deliveryInstructions, notes: d.notes, subtotal, deliveryFee: fee, total,
          paymentProofUrl: d.paymentProofUrl, paymentStatus: 'UNDER_REVIEW',
          items: { create: lines.map(({ i, p }) => ({
            productId: i.productId, productName: i.product.name, variationName: p.variation?.name, imageUrl: i.product.imageUrl,
            extrasSnapshot: p.extras.map((e) => ({ name: e.name, price: e.price.toString() })),
            unitPrice: p.unit, quantity: i.quantity, lineTotal: p.line, instructions: i.instructions,
          })) },
          history: { create: { status: 'PENDING' } },
          ...(d.fulfillment === 'DELIVERY' ? { delivery: { create: {} } } : {}),
        },
        include: orderInclude,
      });
      await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
      return created;
    });
    let order: Awaited<ReturnType<typeof createOrder>> | undefined;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        order = await createOrder(this.nextOrderCode());
        break;
      } catch (error) {
        if (!this.isOrderNumberCollision(error) || attempt === 4) throw error;
      }
    }
    if (!order) throw new BadRequestException('Could not generate a unique order code, please retry');

    this.bus.toStaff('order:new', { id: order.id, orderNumber: order.orderNumber, customerName: order.customerName, total: order.total });
    await this.notif.notify(userId, 'Order placed', `Your order ${order.orderNumber} has been received.`, { orderId: order.id, kind: 'order' });
    return order;
  }

  mine(userId: string) { return this.prisma.order.findMany({ where: { customerId: userId }, include: { items: true }, orderBy: { createdAt: 'desc' } }); }

  async getFor(user: AuthUser, id: string) {
    const o = await this.prisma.order.findUnique({ where: { id }, include: orderInclude });
    if (!o) throw new NotFoundException('Order not found');
    const owner = o.customerId === user.id;
    const isDriver = o.delivery?.driverId === user.id;
    if (!owner && !isDriver && !(user.type === 'STAFF' && can(user, 'orders.view', 'orders.manage'))) throw new ForbiddenException();
    if (owner) { const { internalNotes, ...rest } = o; return rest; }
    return o;
  }

  async transition(orderId: string, to: OrderStatus, actor: AuthUser | null, reason?: string) {
    const o = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!o) throw new NotFoundException('Order not found');
    if (!TRANSITIONS[o.status].includes(to)) throw new BadRequestException(`Cannot change order from ${o.status} to ${to}`);
    if (to === 'ACCEPTED' && o.paymentStatus !== 'APPROVED') throw new BadRequestException('Payment proof must be approved before accepting this order');
    if ((to === 'REJECTED' || to === 'CANCELLED') && !reason?.trim()) throw new BadRequestException('A reason is required');
    if (to === 'OUT_FOR_DELIVERY' && o.fulfillment !== 'DELIVERY') throw new BadRequestException('Pickup orders cannot go out for delivery');
    const updated = await this.prisma.order.update({
      where: { id: orderId },
      data: { status: to, statusReason: reason, history: { create: { status: to, note: reason } },
        ...(to === 'DELIVERED' && o.fulfillment === 'DELIVERY' ? { delivery: { update: { status: 'DELIVERED' } } } : {}) },
      include: orderInclude,
    });
    const payload = { orderId, orderNumber: o.orderNumber, status: to, reason };
    this.bus.toUser(o.customerId, 'order:status', payload);
    this.bus.toStaff('order:updated', payload);
    await this.notif.notify(o.customerId, `Order ${o.orderNumber}`, `Your order is ${LABEL[to]}.${reason ? ` Reason: ${reason}` : ''}`, { orderId, kind: 'order', status: to });
    if (actor) await this.log.log(actor.id, `order.${to.toLowerCase()}`, 'Order', orderId, { reason });
    return updated;
  }

  async replacePaymentProof(user: AuthUser, orderId: string, proofUrl: string) {
    const order = await this.prisma.order.findFirst({ where: { id: orderId, customerId: user.id } });
    if (!order) throw new NotFoundException('Order not found');
    if (order.status !== 'PENDING' || order.paymentStatus !== 'REJECTED') {
      throw new BadRequestException('A new receipt can only be uploaded after the previous proof is rejected');
    }
    await this.prisma.order.update({
      where: { id: orderId },
      data: { paymentProofUrl: proofUrl, paymentStatus: 'UNDER_REVIEW', paymentReviewNote: null, paymentReviewedAt: null },
    });
    await this.bus.toStaff('order:updated', { orderId, orderNumber: order.orderNumber, paymentStatus: 'UNDER_REVIEW' });
    return this.prisma.order.findUnique({ where: { id: orderId }, include: orderInclude });
  }

  async reviewPayment(orderId: string, status: 'APPROVED' | 'REJECTED', reason: string | undefined, actor: AuthUser) {
    if (status === 'REJECTED' && !reason?.trim()) throw new BadRequestException('A reason is required when rejecting payment proof');
    const changed = await this.prisma.order.updateMany({
      where: { id: orderId, paymentStatus: 'UNDER_REVIEW', paymentProofUrl: { not: null } },
      data: { paymentStatus: status, paymentReviewNote: reason?.trim() || null, paymentReviewedAt: new Date() },
    });
    if (!changed.count) {
      const exists = await this.prisma.order.findUnique({ where: { id: orderId }, select: { id: true } });
      if (!exists) throw new NotFoundException('Order not found');
      throw new BadRequestException('This payment proof is no longer awaiting review');
    }
    const order = await this.prisma.order.findUniqueOrThrow({ where: { id: orderId }, include: orderInclude });
    this.bus.toUser(order.customerId, 'order:payment', { orderId, orderNumber: order.orderNumber, paymentStatus: status });
    this.bus.toStaff('order:updated', { orderId, orderNumber: order.orderNumber, paymentStatus: status });
    await this.notif.notify(
      order.customerId,
      `Payment ${status === 'APPROVED' ? 'approved' : 'needs attention'}`,
      status === 'APPROVED' ? `Your payment for ${order.orderNumber} has been confirmed.` : `Please review the payment note for ${order.orderNumber}${reason?.trim() ? `: ${reason.trim()}` : ''} and upload a new receipt.`,
      { orderId, kind: 'order', paymentStatus: status },
    );
    await this.log.log(actor.id, `order.payment_${status.toLowerCase()}`, 'Order', orderId, { reason });
    return order;
  }

  async cancelByCustomer(user: AuthUser, id: string) {
    const o = await this.prisma.order.findFirst({ where: { id, customerId: user.id } });
    if (!o) throw new NotFoundException();
    if (o.status !== 'PENDING') throw new BadRequestException('Only pending orders can be cancelled. Please contact the restaurant.');
    return this.transition(id, 'CANCELLED', null, 'Cancelled by customer');
  }
}

@ApiTags('orders')
@Controller('orders')
export class OrdersController {
  constructor(private svc: OrdersService, private prisma: PrismaService, private log: ActivityLogService, private bus: RealtimeBus, private notif: NotificationsService) {}

  @Post() place(@CurrentUser() u: AuthUser, @Body() d: PlaceOrderDto) { return this.svc.place(u.id, d); }
  @Get('mine') mine(@CurrentUser() u: AuthUser) { return this.svc.mine(u.id); }
  @Post('mine/:id/cancel') cancel(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.cancelByCustomer(u, id); }
  @Patch('mine/:id/payment-proof') replacePaymentProof(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: PaymentProofDto) { return this.svc.replacePaymentProof(u, id, d.paymentProofUrl); }

  @Get() @RequirePermissions('orders.view', 'orders.manage')
  async list(@Query('status') status?: OrderStatus, @Query('q') q?: string, @Query('page') page = '1') {
    const where: Prisma.OrderWhereInput = {
      ...(status ? { status } : {}),
      ...(q ? { OR: [{ orderNumber: { contains: q, mode: 'insensitive' } }, { customerName: { contains: q, mode: 'insensitive' } }, { customerPhone: { contains: q } }] } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.order.findMany({ where, include: { items: true, delivery: true }, orderBy: { createdAt: 'desc' }, take: 25, skip: (Math.max(1, +page) - 1) * 25 }),
      this.prisma.order.count({ where }),
    ]);
    return { items, total };
  }
  @Get(':id') one(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.getFor(u, id); }

  @Patch(':id/status') @RequirePermissions('orders.manage')
  setStatus(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: StatusDto) { return this.svc.transition(id, d.status, u, d.reason); }

  @Patch(':id/payment-review') @RequirePermissions('orders.manage')
  reviewPayment(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: PaymentReviewDto) { return this.svc.reviewPayment(id, d.status, d.reason, u); }

  @Patch(':id/notes') @RequirePermissions('orders.manage')
  async notes(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: NotesDto) {
    await this.prisma.order.update({ where: { id }, data: { internalNotes: d.internalNotes } });
    await this.log.log(u.id, 'order.note', 'Order', id); return { success: true };
  }
  @Patch(':id/assign') @RequirePermissions('deliveries.manage', 'orders.manage')
  async assign(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: AssignDto) {
    const order = await this.prisma.order.findUnique({ where: { id } });
    if (!order || order.fulfillment !== 'DELIVERY') throw new BadRequestException('Only delivery orders can be assigned');
    const driver = await this.prisma.user.findFirst({ where: { id: d.driverId, type: 'STAFF', status: 'ACTIVE', roles: { some: { role: { name: 'DELIVERY_STAFF' } } } } });
    if (!driver) throw new BadRequestException('Driver not found');
    await this.prisma.delivery.upsert({ where: { orderId: id }, update: { driverId: driver.id, status: 'ASSIGNED' }, create: { orderId: id, driverId: driver.id, status: 'ASSIGNED' } });
    await this.notif.notify(driver.id, 'New delivery assigned', `Order ${order.orderNumber} has been assigned to you.`, { orderId: id, kind: 'delivery' });
    await this.log.log(u.id, 'order.assign', 'Order', id, { driverId: driver.id });
    return { success: true };
  }
}
@Module({ imports: [CartsModule], controllers: [OrdersController], providers: [OrdersService], exports: [OrdersService] })
export class OrdersModule {}
