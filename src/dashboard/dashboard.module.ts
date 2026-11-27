import { BadRequestException, Controller, Get, Module, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { PrismaService } from '../common/common.module';
import { RequirePermissions } from '../common/decorators';

@ApiTags('dashboard')
@Controller()
export class DashboardController {
  constructor(private prisma: PrismaService) {}

  @Get('dashboard') @RequirePermissions('orders.view', 'reports.view', 'support.chat')
  async stats(@Query('range') range = '7d') {
    if (!['today', '7d', '30d', 'month'].includes(range)) {
      throw new BadRequestException('Range must be today, 7d, 30d or month');
    }
    const now = new Date();
    const startOfDay = new Date(now); startOfDay.setHours(0, 0, 0, 0);
    const activityStart = new Date(startOfDay);
    if (range === '7d') activityStart.setDate(activityStart.getDate() - 6);
    if (range === '30d') activityStart.setDate(activityStart.getDate() - 29);
    if (range === 'month') activityStart.setDate(1);
    const count = (s: string) => this.prisma.order.count({ where: { status: s as never } });
    const [total, today, pending, accepted, delivered, cancelled, customers, products, missedCalls, byStatus, recentOrders, recentCustomers, unread, popular, activityOrders, restaurantSettings] = await Promise.all([
      this.prisma.order.count(), this.prisma.order.count({ where: { createdAt: { gte: startOfDay } } }),
      count('PENDING'), count('ACCEPTED'), count('DELIVERED'), this.prisma.order.count({ where: { status: { in: ['CANCELLED', 'REJECTED'] } } }),
      this.prisma.user.count({ where: { type: 'CUSTOMER' } }), this.prisma.product.count({ where: { isArchived: false, isAvailable: true } }),
      this.prisma.callSession.count({ where: { status: 'MISSED' } }),
      this.prisma.order.groupBy({ by: ['status'], _count: true }),
      this.prisma.order.findMany({ orderBy: { createdAt: 'desc' }, take: 8, select: { id: true, orderNumber: true, customerName: true, status: true, total: true, createdAt: true, fulfillment: true, items: { select: { productName: true, quantity: true } } } }),
      this.prisma.user.findMany({ where: { type: 'CUSTOMER' }, orderBy: { createdAt: 'desc' }, take: 5, select: { id: true, fullName: true, email: true, createdAt: true } }),
      this.prisma.message.count({ where: { readAt: null, sender: { type: 'CUSTOMER' } } }),
      this.prisma.orderItem.groupBy({ by: ['productId', 'productName'], _sum: { quantity: true }, orderBy: { _sum: { quantity: 'desc' } }, take: 5 }),
      this.prisma.order.findMany({ where: { createdAt: { gte: activityStart, lte: now } }, select: { createdAt: true } }),
      this.prisma.restaurantSettings.findFirst({ select: { status: true } }),
    ]);
    const productIds = popular.flatMap((product) => product.productId ? [product.productId] : []);
    const popularImages = productIds.length
      ? await this.prisma.product.findMany({ where: { id: { in: productIds } }, select: { id: true, imageUrl: true } })
      : [];
    const imageByProductId = new Map(popularImages.map((product) => [product.id, product.imageUrl]));
    const dayKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    const ordersByDay = new Map<string, number>();
    const ordersByHour = new Map<number, number>();
    for (const order of activityOrders) {
      const key = dayKey(order.createdAt);
      ordersByDay.set(key, (ordersByDay.get(key) ?? 0) + 1);
      const hour = order.createdAt.getHours();
      ordersByHour.set(hour, (ordersByHour.get(hour) ?? 0) + 1);
    }
    const orderActivity = range === 'today'
      ? Array.from({ length: 24 }, (_, hour) => ({
          label: new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour).toLocaleTimeString('en', { hour: 'numeric' }),
          count: ordersByHour.get(hour) ?? 0,
        }))
      : (() => {
          const days = [];
          const cursor = new Date(activityStart);
          while (cursor <= now) {
            const date = new Date(cursor);
            days.push({
              label: date.toLocaleDateString('en', range === '7d' ? { weekday: 'short' } : { month: 'short', day: 'numeric' }),
              count: ordersByDay.get(dayKey(date)) ?? 0,
            });
            cursor.setDate(cursor.getDate() + 1);
          }
          return days;
        })();
    return {
      totalOrders: total, todayOrders: today, pendingOrders: pending, acceptedOrders: accepted, completedOrders: delivered, cancelledOrders: cancelled,
      totalCustomers: customers, activeProducts: products, unreadMessages: unread, missedCalls, restaurantStatus: restaurantSettings?.status ?? null,
      ordersByStatus: byStatus.map((s) => ({ status: s.status, count: s._count })),
      orderActivity,
      popularProducts: popular.map((p) => ({ name: p.productName, quantity: p._sum.quantity ?? 0, imageUrl: p.productId ? imageByProductId.get(p.productId) ?? null : null })),
      recentOrders, recentCustomers,
    };
  }
  @Get('activity-logs') @RequirePermissions('logs.view')
  logs(@Query('page') page = '1') {
    return this.prisma.adminActivityLog.findMany({ orderBy: { createdAt: 'desc' }, take: 50, skip: (Math.max(1, +page) - 1) * 50, include: { actor: { select: { fullName: true, email: true } } } });
  }
}
@Module({ controllers: [DashboardController] })
export class DashboardModule {}
