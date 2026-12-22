import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ApmMiddleware } from './apm.middleware';
import { MetricsController } from './metrics.controller';

@Module({ controllers: [MetricsController] })
export class ApmModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(ApmMiddleware).forRoutes('*');
  }
}
