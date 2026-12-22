import { BadRequestException, Injectable } from '@nestjs/common';
import { TenantContextValue, tenantContext } from './tenant-context';

@Injectable()
export class TenantContextService {
  run<T>(context: TenantContextValue, callback: () => T): T {
    return tenantContext.run(context, callback);
  }

  getContext(): TenantContextValue | undefined {
    return tenantContext.get();
  }

  getTenantId(): string | undefined {
    return tenantContext.getTenantId();
  }

  getTenantSlug(): string | undefined {
    return tenantContext.getTenantSlug();
  }

  requireTenantId(): string {
    const tenantId = tenantContext.getTenantId();
    if (!tenantId) {
      throw new BadRequestException(
        'Tenant context is required for this operation; provide X-Tenant-Id or use a tenant subdomain.',
      );
    }
    return tenantId;
  }
}
