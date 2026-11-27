import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/common/common.module';

// Verifies every module/provider/guard resolves (no DB needed: Prisma is stubbed).
describe('App wiring', () => {
  it('boots the Nest application context', async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService).useValue({}).compile();
    const app = mod.createNestApplication();
    await app.init();
    await app.close();
  });
});
