import { NestFactory, Reflector } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { Logger } from 'nestjs-pino';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';
import { TransformInterceptor } from './common/interceptors/transform.interceptor';
import { httpMetrics } from './common/metrics/metrics';
import { setupGracefulShutdown } from './common/shutdown/graceful-shutdown';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
    rawBody: true,
  });
  const config = app.get(ConfigService);
  const logger = app.get(Logger);

  app.useLogger(logger);
  app.setGlobalPrefix(config.get<string>('API_PREFIX', 'api/v1'));
  app.useGlobalFilters(new HttpExceptionFilter());
  app.useGlobalInterceptors(new TransformInterceptor(app.get(Reflector)));
  app.set('trust proxy', Number(config.get<string>('TRUST_PROXY_HOPS', '0')));
  app.use(httpMetrics.middleware);
  app.use(helmet());
  app.enableCors({
    origin: config.get<string>(
      'FRONTEND_URL',
      config.get<string>('CORS_ORIGIN'),
    ),
    credentials: true,
  });

  if (config.get<string>('NODE_ENV', 'development') !== 'production') {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('SorobanLard API')
      .setVersion('1.0')
      .build();
    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('docs', app, document);
  }

  const port = Number(config.get<string>('PORT', '3000'));
  setupGracefulShutdown(app, {
    drainDelayMs: Number(config.get<string>('SHUTDOWN_DRAIN_DELAY_MS', '5000')),
    timeoutMs: Number(config.get<string>('SHUTDOWN_TIMEOUT_MS', '30000')),
    logger,
  });
  await app.listen(port);
  logger.log(`Application is running on: ${await app.getUrl()}`);
}

bootstrap();
