import { BadRequestException, Body, Controller, Delete, Get, Injectable, Module, NotFoundException, Param, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IsArray, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../common/common.module';
import { AuthUser, CurrentUser } from '../common/decorators';

class AddItemDto {
  @IsString() productId: string; @IsOptional() @IsString() variationId?: string;
  @IsOptional() @IsArray() extraIds?: string[]; @IsInt() @Min(1) @Max(50) quantity: number;
  @IsOptional() @IsString() instructions?: string;
}
class QtyDto { @IsInt() @Min(1) @Max(50) quantity: number; @IsOptional() @IsString() instructions?: string; }

export const cartInclude = { items: { include: { product: { include: { variations: true, extras: true } } }, orderBy: { id: 'asc' as const } } };
type CartWith = Prisma.CartGetPayload<{ include: typeof cartInclude }>;

/** Prices are always computed on the server from current product data. */
export function priceItem(i: CartWith['items'][number]) {
  const variation = i.variationId ? i.product.variations.find((v) => v.id === i.variationId) : undefined;
  const extras = i.product.extras.filter((e) => i.extraIds.includes(e.id) && e.isActive);
  const unit = new Prisma.Decimal(i.product.price).plus(variation?.priceDelta ?? 0).plus(extras.reduce((s, e) => s.plus(e.price), new Prisma.Decimal(0)));
  return { variation, extras, unit, line: unit.times(i.quantity) };
}

@Injectable()
export class CartsService {
  constructor(private prisma: PrismaService) {}
  async get(userId: string) {
    const cart = await this.prisma.cart.upsert({ where: { userId }, update: {}, create: { userId }, include: cartInclude });
    const items = cart.items.map((i) => {
      const p = priceItem(i);
      return {
        id: i.id, productId: i.productId, name: i.product.name, imageUrl: i.product.imageUrl, quantity: i.quantity, instructions: i.instructions,
        available: i.product.isAvailable && !i.product.isArchived,
        variation: p.variation ? { id: p.variation.id, name: p.variation.name } : null,
        extras: p.extras.map((e) => ({ id: e.id, name: e.name, price: e.price })),
        unitPrice: p.unit, lineTotal: p.line,
      };
    });
    const subtotal = items.reduce((s, i) => s.plus(i.lineTotal), new Prisma.Decimal(0));
    return { id: cart.id, items, subtotal, itemCount: items.reduce((s, i) => s + i.quantity, 0) };
  }
  async add(userId: string, d: AddItemDto) {
    const product = await this.prisma.product.findFirst({ where: { id: d.productId, isArchived: false }, include: { variations: true, extras: true } });
    if (!product) throw new NotFoundException('Product not found');
    if (!product.isAvailable) throw new BadRequestException(`${product.name} is currently unavailable`);
    if (product.variations.length && !d.variationId) throw new BadRequestException('Please choose a size/variation');
    if (d.variationId && !product.variations.some((v) => v.id === d.variationId)) throw new BadRequestException('Invalid variation');
    const extraIds = [...new Set(d.extraIds ?? [])];
    if (extraIds.some((id) => !product.extras.some((e) => e.id === id && e.isActive))) throw new BadRequestException('Invalid extra');
    const cart = await this.prisma.cart.upsert({ where: { userId }, update: {}, create: { userId } });
    const same = await this.prisma.cartItem.findFirst({
      where: { cartId: cart.id, productId: d.productId, variationId: d.variationId ?? null, instructions: d.instructions ?? null, extraIds: { equals: extraIds.sort() } },
    });
    if (same) await this.prisma.cartItem.update({ where: { id: same.id }, data: { quantity: Math.min(50, same.quantity + d.quantity) } });
    else await this.prisma.cartItem.create({ data: { cartId: cart.id, productId: d.productId, variationId: d.variationId, extraIds, quantity: d.quantity, instructions: d.instructions } });
    return this.get(userId);
  }
  async update(userId: string, itemId: string, d: QtyDto) {
    const item = await this.prisma.cartItem.findFirst({ where: { id: itemId, cart: { userId } } });
    if (!item) throw new NotFoundException();
    await this.prisma.cartItem.update({ where: { id: itemId }, data: { quantity: d.quantity, ...(d.instructions !== undefined ? { instructions: d.instructions } : {}) } });
    return this.get(userId);
  }
  async remove(userId: string, itemId: string) {
    await this.prisma.cartItem.deleteMany({ where: { id: itemId, cart: { userId } } });
    return this.get(userId);
  }
  async clear(userId: string) { await this.prisma.cartItem.deleteMany({ where: { cart: { userId } } }); return this.get(userId); }
}

@ApiTags('cart')
@Controller('cart')
export class CartsController {
  constructor(private svc: CartsService) {}
  @Get() get(@CurrentUser() u: AuthUser) { return this.svc.get(u.id); }
  @Post('items') add(@CurrentUser() u: AuthUser, @Body() d: AddItemDto) { return this.svc.add(u.id, d); }
  @Patch('items/:id') update(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: QtyDto) { return this.svc.update(u.id, id, d); }
  @Delete('items/:id') remove(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.remove(u.id, id); }
  @Delete() clear(@CurrentUser() u: AuthUser) { return this.svc.clear(u.id); }
}
@Module({ controllers: [CartsController], providers: [CartsService], exports: [CartsService] })
export class CartsModule {}
