import {
  Controller,
  Get,
  Header,
  Headers,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import { createHash, timingSafeEqual } from 'crypto';
import { SkipTransform } from '../decorators/skip-transform.decorator';
import { apmRegistry } from './apm.registry';

const digest = (value: string) => createHash('sha256').update(value).digest();

@ApiTags('metrics')
@ApiBearerAuth('metrics-token')
@Controller('metrics')
export class MetricsController {
  constructor(private readonly config: ConfigService) {}

  @Get()
  @SkipTransform()
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @ApiProduces('text/plain')
  @ApiOperation({ summary: 'Prometheus performance metrics (requires METRICS_TOKEN)' })
  getMetrics(@Headers('authorization') authorization?: string): string {
    const token = this.config.get<string>('METRICS_TOKEN');
    if (!token) throw new NotFoundException();
    if (!timingSafeEqual(digest(authorization ?? ''), digest(`Bearer ${token}`))) {
      throw new UnauthorizedException();
    }
    return apmRegistry.render();
  }
}
