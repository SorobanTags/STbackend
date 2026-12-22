// cache.module.ts — issue #92: Redis-backed API response caching layer
import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { CacheService } from './cache.service';
import { HttpCacheInterceptor } from './cache.interceptor';
import { REDIS_CLIENT } from './cache.constants';

@Global()
@Module({
  providers: [
    CacheService,
    HttpCacheInterceptor,
    {
      provide: REDIS_CLIENT,
      useFactory: (configService: ConfigService) => {
        const redisUrl = configService.get<string>('REDIS_URL', 'redis://localhost:6379');
        return new Redis(redisUrl);
      },
      inject: [ConfigService],
    },
  ],
  exports: [CacheService, HttpCacheInterceptor, REDIS_CLIENT],
})
export class CacheModule {}
