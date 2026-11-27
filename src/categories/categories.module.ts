import { Body, Controller, Delete, Get, Module, NotFoundException, Param, Patch, Post, Put, BadRequestException } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IsArray, IsBoolean, IsOptional, IsString, MinLength } from 'class-validator';
import { ActivityLogService, PrismaService } from '../common/common.module';
import { AuthUser, CurrentUser, Public, RequirePermissions } from '../common/decorators';

class CategoryDto { @IsString() @MinLength(2) name: string; @IsOptional() @IsString() imageUrl?: string; @IsOptional() @IsBoolean() isActive?: boolean; }
class ReorderDto { @IsArray() ids: string[]; }

@ApiTags('categories')
@Controller('categories')
export class CategoriesController {
  constructor(private prisma: PrismaService, private log: ActivityLogService) {}
  @Public() @Get() list() { return this.prisma.category.findMany({ where: { isActive: true }, orderBy: { sortOrder: 'asc' } }); }
  @Get('admin/all') @RequirePermissions('categories.manage', 'products.manage')
  all() { return this.prisma.category.findMany({ orderBy: { sortOrder: 'asc' }, include: { _count: { select: { products: true } } } }); }
  @Post() @RequirePermissions('categories.manage')
  async create(@CurrentUser() u: AuthUser, @Body() d: CategoryDto) {
    const max = await this.prisma.category.aggregate({ _max: { sortOrder: true } });
    const c = await this.prisma.category.create({ data: { ...d, sortOrder: (max._max.sortOrder ?? 0) + 1 } });
    await this.log.log(u.id, 'category.create', 'Category', c.id); return c;
  }
  @Put('reorder') @RequirePermissions('categories.manage')
  async reorder(@Body() d: ReorderDto) {
    await this.prisma.$transaction(d.ids.map((id, i) => this.prisma.category.update({ where: { id }, data: { sortOrder: i } })));
    return { success: true };
  }
  @Patch(':id') @RequirePermissions('categories.manage')
  async update(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: CategoryDto) {
    const exists = await this.prisma.category.findUnique({ where: { id } }); if (!exists) throw new NotFoundException();
    await this.log.log(u.id, 'category.update', 'Category', id);
    return this.prisma.category.update({ where: { id }, data: d });
  }
  @Delete(':id') @RequirePermissions('categories.manage')
  async remove(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    const n = await this.prisma.product.count({ where: { categoryId: id } });
    if (n > 0) throw new BadRequestException(`Category has ${n} product(s). Move or delete them first, or deactivate the category instead.`);
    await this.prisma.category.delete({ where: { id } });
    await this.log.log(u.id, 'category.delete', 'Category', id); return { success: true };
  }
}
@Module({ controllers: [CategoriesController] })
export class CategoriesModule {}
