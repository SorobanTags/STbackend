import { AsyncLocalStorage } from 'async_hooks';

export interface TenantContextValue {
  tenantId: string;
  tenantSlug: string;
}

const storage = new AsyncLocalStorage<TenantContextValue>();

export const tenantContext = {
  run<T>(value: TenantContextValue, callback: () => T): T {
    return storage.run(value, callback);
  },
  get(): TenantContextValue | undefined {
    return storage.getStore();
  },
  getTenantId(): string | undefined {
    return storage.getStore()?.tenantId;
  },
  getTenantSlug(): string | undefined {
    return storage.getStore()?.tenantSlug;
  },
};
