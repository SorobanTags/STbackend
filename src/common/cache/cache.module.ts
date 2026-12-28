// cache.module.ts — issue #92: Redis-backed API response caching layer
import { Global, Module } from '@nestjs/common';
import { CacheService } from './cache.service';
import { HttpCacheInterceptor } from './cache.interceptor';

@Global()
@Module({
  providers: [CacheService, HttpCacheInterceptor],
  exports: [CacheService, HttpCacheInterceptor],
})
export class CacheModule {}
