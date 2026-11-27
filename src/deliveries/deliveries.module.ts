import { BadRequestException, Body, Controller, Get, Module, NotFoundException, Param, Patch, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString } from 'class-validator';
import { PrismaService } from '../common/common.module';
import { AuthUser, CurrentUser, RequirePermissions } from '../common/decorators';
import { OrdersModule, OrdersService } from '../orders/orders.module';

class DeliveryStatusDto { @IsIn(['PICKED_UP', 'DELIVERED', 'FAILED']) status: 'PICKED_UP' | 'DELIVERED' | 'FAILED'; @IsOptional() @IsString() notes?: string; }

@ApiTags('deliveries')
@Controller('deliveries')
export class DeliveriesController {
  constructor(private prisma: PrismaService, private orders: OrdersService) {}

  /** Admin view of all deliveries. */
  @Get() @RequirePermissions('deliveries.manage')
  all(@Query('status') status?: string) {
    return this.prisma.delivery.findMany({
      where: status ? { status: status as never } : {}, orderBy: { updatedAt: 'desc' }, take: 100,
      include: { order: { select: { id: true, orderNumber: true, customerName: true, customerPhone: true, deliveryAddress: true, status: true } }, driver: { select: { id: true, fullName: true } } },
    });
  }
  /** Delivery staff only ever see their own assignments. */
  @Get('mine') @RequirePermissions('deliveries.assigned')
  mine(@CurrentUser() u: AuthUser) {
    return this.prisma.delivery.findMany({
      where: { driverId: u.id, order: { status: { in: ['PREPARING', 'READY_FOR_PICKUP', 'OUT_FOR_DELIVERY', 'ACCEPTED'] } } },
      include: { order: { select: { id: true, orderNumber: true, customerName: true, customerPhone: true, deliveryAddress: true, deliveryInstructions: true, status: true, total: true } } },
    });
  }
  @Patch(':id/status') @RequirePermissions('deliveries.assigned', 'deliveries.manage')
  async update(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: DeliveryStatusDto) {
    const del = await this.prisma.delivery.findUnique({ where: { id } });
    if (!del) throw new NotFoundException();
    const isManager = u.roles.includes('SUPER_ADMIN') || u.permissions.includes('deliveries.manage');
    if (!isManager && del.driverId !== u.id) throw new BadRequestException('This delivery is not assigned to you');
    await this.prisma.delivery.update({ where: { id }, data: { status: d.status, notes: d.notes } });
    if (d.status === 'PICKED_UP') await this.orders.transition(del.orderId, 'OUT_FOR_DELIVERY', u);
    if (d.status === 'DELIVERED') await this.orders.transition(del.orderId, 'DELIVERED', u);
    return { success: true };
  }
}
@Module({ imports: [OrdersModule], controllers: [DeliveriesController] })
export class DeliveriesModule {}
