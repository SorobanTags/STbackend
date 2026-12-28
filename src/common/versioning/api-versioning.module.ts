// api-versioning.module.ts — issue #186
import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_INTERCEPTOR, DiscoveryModule } from '@nestjs/core';
import { ApiVersionInterceptor } from './api-version.interceptor';
import { ApiVersionsController, DeprecatedRouteRegistry } from './api-versions.controller';
import { DeprecationUsageService } from './deprecation-usage.service';

@Global()
@Module({
  imports: [ConfigModule, DiscoveryModule],
  controllers: [ApiVersionsController],
  providers: [
    DeprecationUsageService,
    DeprecatedRouteRegistry,
    { provide: APP_INTERCEPTOR, useClass: ApiVersionInterceptor },
  ],
  exports: [DeprecationUsageService, DeprecatedRouteRegistry],
})
export class ApiVersioningModule {}
