import { Controller, ForbiddenException, Get, Header, Headers } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { createHash, timingSafeEqual } from 'crypto';
import { SkipTransform } from '../decorators/skip-transform.decorator';
import { httpMetrics } from './metrics';

const digest = (value: string) => createHash('sha256').update(value).digest();

@ApiTags('metrics')
@Controller('metrics')
export class MetricsController {
  constructor(private readonly config: ConfigService) {}

  @Get()
  @SkipTransform()
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  @ApiOperation({ summary: 'Prometheus metrics (bearer METRICS_TOKEN)' })
  metrics(@Headers('authorization') authorization?: string): string {
    const token = this.config.get<string>('METRICS_TOKEN');
    if (token) {
      if (!timingSafeEqual(digest(authorization ?? ''), digest(`Bearer ${token}`))) {
        throw new ForbiddenException('Invalid metrics token');
      }
    } else if (this.config.get<string>('NODE_ENV') === 'production') {
      throw new ForbiddenException('METRICS_TOKEN is not configured');
    }
    return httpMetrics.render();
  }
}
