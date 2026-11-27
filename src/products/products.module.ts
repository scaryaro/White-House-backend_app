import { Body, Controller, Delete, Get, Module, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsInt, IsNumber, IsOptional, IsString, Min, MinLength, ValidateNested } from 'class-validator';
import { Prisma } from '@prisma/client';
import { ActivityLogService, PrismaService, RealtimeBus } from '../common/common.module';
import { AuthUser, CurrentUser, Public, RequirePermissions } from '../common/decorators';

class VariationDto { @IsString() name: string; @IsNumber() @Min(0) priceDelta: number; }
class ExtraDto { @IsString() name: string; @IsNumber() @Min(0) price: number; }
class ProductDto {
  @IsString() @MinLength(2) name: string;
  @IsString() description: string;
  @IsString() categoryId: string;
  @IsNumber() @Min(0) price: number;
  @IsOptional() @IsString() imageUrl?: string;
  @IsOptional() @IsBoolean() isAvailable?: boolean;
  @IsOptional() @IsBoolean() isFeatured?: boolean;
  @IsOptional() @IsBoolean() isPopular?: boolean;
  @IsOptional() @IsBoolean() isSpecial?: boolean;
  @IsOptional() @IsBoolean() isArchived?: boolean;
  @IsOptional() @IsInt() @Min(0) prepTimeMinutes?: number;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => VariationDto) variations?: VariationDto[];
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => ExtraDto) extras?: ExtraDto[];
}
const include = { category: true, variations: true, extras: { where: { isActive: true } } };

@ApiTags('products')
@Controller('products')
export class ProductsController {
  constructor(private prisma: PrismaService, private log: ActivityLogService, private bus: RealtimeBus) {}

  @Public() @Get()
  list(@Query('q') q?: string, @Query('categoryId') categoryId?: string, @Query('available') available?: string,
       @Query('featured') featured?: string, @Query('popular') popular?: string, @Query('special') special?: string,
       @Query('sort') sort?: 'price_asc' | 'price_desc' | 'name') {
    const where: Prisma.ProductWhereInput = { isArchived: false, category: { isActive: true } };
    if (q) where.OR = [{ name: { contains: q, mode: 'insensitive' } }, { description: { contains: q, mode: 'insensitive' } }, { category: { name: { contains: q, mode: 'insensitive' } } }];
    if (categoryId) where.categoryId = categoryId;
    if (available === 'true') where.isAvailable = true;
    if (featured === 'true') where.isFeatured = true;
    if (popular === 'true') where.isPopular = true;
    if (special === 'true') where.isSpecial = true;
    const orderBy: Prisma.ProductOrderByWithRelationInput = sort === 'price_asc' ? { price: 'asc' } : sort === 'price_desc' ? { price: 'desc' } : { name: 'asc' };
    return this.prisma.product.findMany({ where, orderBy, include });
  }
  @Get('admin/all') @RequirePermissions('products.manage', 'orders.manage')
  adminList(@Query('q') q?: string) {
    return this.prisma.product.findMany({ where: q ? { name: { contains: q, mode: 'insensitive' } } : {}, include: { category: true, variations: true, extras: true }, orderBy: { updatedAt: 'desc' } });
  }
  @Public() @Get(':id')
  async one(@Param('id') id: string) {
    const p = await this.prisma.product.findFirst({ where: { id, isArchived: false }, include });
    if (!p) throw new NotFoundException('Product not found'); return p;
  }
  @Post() @RequirePermissions('products.manage')
  async create(@CurrentUser() u: AuthUser, @Body() d: ProductDto) {
    const { variations, extras, ...rest } = d;
    const p = await this.prisma.product.create({ data: { ...rest, variations: { create: variations ?? [] }, extras: { create: extras ?? [] } }, include });
    await this.log.log(u.id, 'product.create', 'Product', p.id, { name: p.name });
    this.bus.toStaff('product:updated', { id: p.id }); return p;
  }
  @Patch(':id') @RequirePermissions('products.manage')
  async update(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: Partial<ProductDto>) {
    const exists = await this.prisma.product.findUnique({ where: { id } }); if (!exists) throw new NotFoundException();
    const { variations, extras, ...rest } = d;
    const p = await this.prisma.product.update({
      where: { id },
      data: {
        ...rest,
        ...(variations ? { variations: { deleteMany: {}, create: variations } } : {}),
        ...(extras ? { extras: { deleteMany: {}, create: extras } } : {}),
      }, include,
    });
    await this.log.log(u.id, 'product.update', 'Product', id, { fields: Object.keys(d) });
    this.bus.toStaff('product:updated', { id: p.id }); return p;
  }
  @Delete(':id') @RequirePermissions('products.manage')
  async remove(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    // Order items keep snapshots, so deletion never alters history.
    await this.prisma.product.delete({ where: { id } });
    await this.log.log(u.id, 'product.delete', 'Product', id);
    this.bus.toStaff('product:updated', { id }); return { success: true };
  }
}
@Module({ controllers: [ProductsController] })
export class ProductsModule {}
