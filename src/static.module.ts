import { Module } from '@nestjs/common';
// Locally-stored uploads are served by main.ts via express.static (no extra dependency).
@Module({})
export class ServeStaticModule {}
