import { BadRequestException } from '@nestjs/common';
import { OrdersService } from '../src/orders/orders.module';

describe('OrdersService payment approval gate', () => {
  it('prevents staff from accepting an order until its payment proof is approved', async () => {
    const order = {
      id: 'order-1',
      status: 'PENDING',
      paymentStatus: 'UNDER_REVIEW',
      fulfillment: 'PICKUP',
      customerId: 'customer-1',
      orderNumber: 'WH-TEST-1',
    };
    const prisma = {
      order: {
        findUnique: jest.fn().mockResolvedValue(order),
        update: jest.fn(),
      },
    };
    const service = new OrdersService(prisma as any, {} as any, {} as any, {} as any);

    await expect(service.transition(order.id, 'ACCEPTED', null)).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.order.update).not.toHaveBeenCalled();
  });
});
