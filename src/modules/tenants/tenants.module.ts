import { Global, Module } from '@nestjs/common';
import { TenantMiddleware } from '../../common/middleware/tenant.middleware';
import { TenantContextService } from '../../common/tenant/tenant-context.service';
import { TenantsController } from './tenants.controller';
import { TenantsService } from './tenants.service';

@Global()
@Module({
  controllers: [TenantsController],
  providers: [TenantsService, TenantContextService, TenantMiddleware],
  exports: [TenantsService, TenantContextService, TenantMiddleware],
})
export class TenantsModule {}
