import { BadRequestException, Body, Controller, Delete, Get, Module, Param, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { PrismaService } from '../common/common.module';
import { RequirePermissions } from '../common/decorators';

const MODELS = ['banners', 'promotions', 'announcements', 'faqs'] as const;
const FIELDS: Record<string, string[]> = {
  banners: ['title', 'subtitle', 'imageUrl', 'sortOrder', 'isActive'],
  promotions: ['title', 'description', 'code', 'isActive', 'startsAt', 'endsAt'],
  announcements: ['title', 'body', 'isActive'],
  faqs: ['question', 'answer', 'sortOrder'],
};

/** Generic CRUD for admin-editable content: banners, promotions, announcements and FAQs. */
@ApiTags('content')
@Controller('content')
export class ContentController {
  constructor(private prisma: PrismaService) {}
  private delegate(model: string) {
    if (!(MODELS as readonly string[]).includes(model)) throw new BadRequestException('Unknown content type');
    const map = { banners: this.prisma.banner, promotions: this.prisma.promotion, announcements: this.prisma.announcement, faqs: this.prisma.faq } as Record<string, any>;
    return map[model];
  }
  private pick(model: string, body: Record<string, unknown>) {
    const out: Record<string, unknown> = {};
    for (const k of FIELDS[model]) if (body[k] !== undefined) out[k] = (k.endsWith('At') && body[k]) ? new Date(body[k] as string) : body[k];
    return out;
  }
  @Get(':model') @RequirePermissions('promotions.manage')
  list(@Param('model') m: string) { return this.delegate(m).findMany({ orderBy: { id: 'asc' } }); }
  @Post(':model') @RequirePermissions('promotions.manage')
  create(@Param('model') m: string, @Body() b: Record<string, unknown>) { return this.delegate(m).create({ data: this.pick(m, b) }); }
  @Patch(':model/:id') @RequirePermissions('promotions.manage')
  update(@Param('model') m: string, @Param('id') id: string, @Body() b: Record<string, unknown>) { return this.delegate(m).update({ where: { id }, data: this.pick(m, b) }); }
  @Delete(':model/:id') @RequirePermissions('promotions.manage')
  async remove(@Param('model') m: string, @Param('id') id: string) { await this.delegate(m).delete({ where: { id } }); return { success: true }; }
}
@Module({ controllers: [ContentController] })
export class PromotionsModule {}
