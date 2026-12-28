import { Controller, Get, INestApplication, Param } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { ApmModule } from './apm.module';
import { ApmRegistry } from './apm.registry';

@Controller('items')
class ItemsController {
  @Get(':id')
  get(@Param('id') id: string) {
    return { id };
  }
}

describe('APM', () => {
  let app: INestApplication;
  const settings: Record<string, string | undefined> = {};

  beforeEach(async () => {
    settings.METRICS_TOKEN = 'scrape-token-123456';
    const module = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), ApmModule],
      controllers: [ItemsController],
    })
      .overrideProvider(ConfigService)
      .useValue({ get: (key: string) => settings[key] })
      .compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api/v1');
    await app.init();
  });

  afterEach(() => app.close());

  const scrape = (token: string) =>
    request(app.getHttpServer()).get('/api/v1/metrics').set('Authorization', `Bearer ${token}`);

  it('records route templates, not raw URLs', async () => {
    await request(app.getHttpServer()).get('/api/v1/items/private-id').expect(200);
    await request(app.getHttpServer()).get('/api/v1/nope').expect(404);
    const { text } = await scrape('scrape-token-123456').expect(200);
    expect(text).toContain('route="/api/v1/items/:id",status="200"');
    expect(text).toContain('route="unmatched",status="404"');
    expect(text).not.toContain('private-id');
  });

  it('rejects a wrong or missing token', async () => {
    await scrape('wrong').expect(401);
    await request(app.getHttpServer()).get('/api/v1/metrics').expect(401);
  });

  it('is hidden when no token is configured', async () => {
    settings.METRICS_TOKEN = undefined;
    await scrape('anything').expect(404);
  });

  it('renders cumulative buckets and backup results', () => {
    const registry = new ApmRegistry();
    registry.recordRequest('GET', '/x', 200, 0.2);
    registry.recordBackup(true, new Date(5000));
    registry.recordBackup(false);
    const text = registry.render();
    expect(text).toContain('le="0.1"} 0');
    expect(text).toContain('le="0.25"} 1');
    expect(text).toContain('le="+Inf"} 1');
    expect(text).toContain('database_backup_runs_total{result="failed"} 1');
    expect(text).toContain('database_backup_last_success_timestamp_seconds 5');
  });

});
