import { tenantContext } from './tenant-context';

export function getTenantId(): string | undefined {
  return tenantContext.getTenantId();
}

export function getTenantSlug(): string | undefined {
  return tenantContext.getTenantSlug();
}

export function getTenantContext() {
  return tenantContext.get();
}
