import { Body, Controller, Get, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthService, ForgotDto, LoginDto, RefreshDto, RegisterDto, ResetDto } from './auth.service';
import { AuthUser, CurrentUser, Public } from '../common/decorators';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private auth: AuthService) {}
  @Public() @Throttle({ default: { limit: 10, ttl: 60000 } }) @Post('register') register(@Body() d: RegisterDto) { return this.auth.register(d); }
  @Public() @Throttle({ default: { limit: 10, ttl: 60000 } }) @Post('login') login(@Body() d: LoginDto) { return this.auth.login(d); }
  @Public() @Post('refresh') refresh(@Body() d: RefreshDto) { return this.auth.refresh(d.refreshToken); }
  @Public() @Post('logout') logout(@Body() d: RefreshDto) { return this.auth.logout(d.refreshToken); }
  @Public() @Throttle({ default: { limit: 5, ttl: 60000 } }) @Post('forgot-password') forgot(@Body() d: ForgotDto) { return this.auth.forgot(d.email); }
  @Public() @Throttle({ default: { limit: 5, ttl: 60000 } }) @Post('reset-password') reset(@Body() d: ResetDto) { return this.auth.reset(d); }
  @Get('me') me(@CurrentUser() u: AuthUser) { return this.auth.me(u.id); }
}
