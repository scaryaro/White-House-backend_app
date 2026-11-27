import 'reflect-metadata';
import { Logger, ValidationPipe, VersioningType } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { join } from 'path';
import { AppModule } from './app.module';

async function bootstrap() {
  if (process.env.NODE_ENV === 'production' && (!process.env.JWT_ACCESS_SECRET || process.env.JWT_ACCESS_SECRET.startsWith('change-me'))) {
    throw new Error('Set a strong JWT_ACCESS_SECRET before running in production');
  }
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['log', 'warn', 'error'] });
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  const origins = [process.env.CLIENT_URL, process.env.ADMIN_URL].filter(Boolean) as string[];
  // Native mobile apps send no Origin header; browsers (admin) must match ADMIN_URL.
  app.enableCors({ origin: process.env.NODE_ENV === 'production' ? origins : true, credentials: true });
  app.setGlobalPrefix('api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: false }));
  app.useStaticAssets(join(process.cwd(), 'uploads'), { prefix: '/uploads' });

  const doc = SwaggerModule.createDocument(app, new DocumentBuilder().setTitle('White House API').setVersion('1.0').addBearerAuth().build());
  SwaggerModule.setup('api/docs', app, doc);

  const port = Number(process.env.PORT || 5000);
  await app.listen(port, '0.0.0.0'); // 0.0.0.0 so a physical phone on the LAN can connect
  new Logger('Bootstrap').log(`API running on http://0.0.0.0:${port}/api/v1  (docs: /api/docs)`);
}
bootstrap();
