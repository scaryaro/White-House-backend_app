import { Body, Controller, Delete, Get, Module, Param, Patch, Post, Put, BadRequestException } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsNumber, IsOptional, IsString, Min } from 'class-validator';
import { ActivityLogService, PrismaService, RealtimeBus } from '../common/common.module';
import { AuthUser, CurrentUser, Public, RequirePermissions } from '../common/decorators';

class SettingsDto {
  @IsOptional() @IsString() name?: string; @IsOptional() @IsString() description?: string; @IsOptional() @IsString() logoUrl?: string;
  @IsOptional() @IsString() phone?: string; @IsOptional() @IsString() email?: string; @IsOptional() @IsString() address?: string;
  @IsOptional() @IsIn(['OPEN', 'CLOSED', 'TEMPORARILY_UNAVAILABLE']) status?: 'OPEN' | 'CLOSED' | 'TEMPORARILY_UNAVAILABLE';
  @IsOptional() @IsString() statusMessage?: string;
  @IsOptional() @IsString() openingTime?: string; @IsOptional() @IsString() closingTime?: string;
  @IsOptional() @IsBoolean() deliveryEnabled?: boolean; @IsOptional() @IsBoolean() pickupEnabled?: boolean;
  @IsOptional() @IsNumber() @Min(0) deliveryFee?: number; @IsOptional() @IsNumber() @Min(0) minimumOrderValue?: number;
  @IsOptional() @IsBoolean() supportChatEnabled?: boolean; @IsOptional() @IsBoolean() supportCallEnabled?: boolean;
  @IsOptional() @IsString() paymentBankName?: string; @IsOptional() @IsString() paymentAccountName?: string;
  @IsOptional() @IsString() paymentAccountNumber?: string;
}
class ZoneDto { @IsString() name: string; @IsNumber() @Min(0) fee: number; @IsOptional() @IsBoolean() isActive?: boolean; }

@ApiTags('restaurant')
@Controller()
export class RestaurantsController {
  constructor(private prisma: PrismaService, private log: ActivityLogService, private bus: RealtimeBus) {}

  /** Everything the customer app needs to render the home screen chrome. */
  @Public() @Get('restaurant')
  async info() {
    const [r, zones, banners, announcements, faqs, promos] = await Promise.all([
      this.prisma.restaurant.findFirst({ include: { settings: true } }),
      this.prisma.deliveryZone.findMany({ where: { isActive: true } }),
      this.prisma.banner.findMany({ where: { isActive: true }, orderBy: { sortOrder: 'asc' } }),
      this.prisma.announcement.findMany({ where: { isActive: true }, orderBy: { createdAt: 'desc' }, take: 5 }),
      this.prisma.faq.findMany({ orderBy: { sortOrder: 'asc' } }),
      this.prisma.promotion.findMany({ where: { isActive: true } }),
    ]);
    return { restaurant: r, zones, banners, announcements, faqs, promotions: promos };
  }
  @Patch('restaurant') @RequirePermissions('settings.manage')
  async update(@CurrentUser() u: AuthUser, @Body() d: SettingsDto) {
    const r = await this.prisma.restaurant.findFirstOrThrow();
    const { name, description, logoUrl, phone, email, address, ...settings } = d;
    await this.prisma.restaurant.update({ where: { id: r.id }, data: { name, description, logoUrl, phone, email, address, settings: { update: settings } } });
    await this.log.log(u.id, 'settings.update', 'Restaurant', r.id, { fields: Object.keys(d) });
    const fresh = await this.prisma.restaurant.findFirstOrThrow({ include: { settings: true } });
    this.bus.server?.emit('restaurant:updated', fresh.settings);
    return fresh;
  }
  @Get('delivery-zones') @RequirePermissions('deliveries.manage', 'settings.manage')
  zones() { return this.prisma.deliveryZone.findMany(); }
  @Post('delivery-zones') @RequirePermissions('deliveries.manage', 'settings.manage')
  addZone(@Body() d: ZoneDto) { return this.prisma.deliveryZone.create({ data: d }); }
  @Patch('delivery-zones/:id') @RequirePermissions('deliveries.manage', 'settings.manage')
  editZone(@Param('id') id: string, @Body() d: ZoneDto) { return this.prisma.deliveryZone.update({ where: { id }, data: d }); }
  @Delete('delivery-zones/:id') @RequirePermissions('deliveries.manage', 'settings.manage')
  async delZone(@Param('id') id: string) { await this.prisma.deliveryZone.delete({ where: { id } }); return { success: true }; }
}
@Module({ controllers: [RestaurantsController] })
export class RestaurantsModule {}
