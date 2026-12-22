import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { resolveTenantIdentifier, TenantMiddleware } from './tenant.middleware';
import { getTenantId } from '../tenant/tenant-context-accessor';

describe('resolveTenantIdentifier', () => {
  it('prefers the X-Tenant-Id header over host resolution', () => {
    expect(
      resolveTenantIdentifier({
        headers: { 'x-tenant-id': '  acme  ', host: 'other.example.com' } as any,
        hostname: 'other.example.com',
      } as any),
    ).toEqual({ identifier: 'acme', source: 'header' });
  });

  it('ignores blank headers', () => {
    expect(
      resolveTenantIdentifier({
        headers: { 'x-tenant-id': '   ', host: 'localhost' } as any,
        hostname: 'localhost',
      } as any),
    ).toBeNull();
  });

  it('extracts a subdomain under the configured base domain', () => {
    expect(
      resolveTenantIdentifier(
        { headers: { host: 'acme.example.com' } as any } as any,
        'example.com',
      ),
    ).toEqual({ identifier: 'acme', source: 'subdomain' });

    expect(
      resolveTenantIdentifier(
        { headers: { host: 'api.example.com' } as any } as any,
        'example.com',
      ),
    ).toBeNull();
  });

  it('treats custom domains as domain lookups when a base domain is configured', () => {
    expect(
      resolveTenantIdentifier(
        { headers: { host: 'academy.acme.io' } as any } as any,
        'example.com',
      ),
    ).toEqual({ identifier: 'academy.acme.io', source: 'domain' });
  });

  it('infers subdomains without a configured base domain', () => {
    expect(
      resolveTenantIdentifier({
        headers: { host: 'acme.sorobanlard.com' } as any,
      } as any),
    ).toEqual({ identifier: 'acme', source: 'subdomain' });

    expect(
      resolveTenantIdentifier({
        headers: { host: 'www.sorobanlard.com' } as any,
      } as any),
    ).toBeNull();
  });

  it('ignores localhost and bare domains without explicit headers', () => {
    expect(
      resolveTenantIdentifier({
        headers: { host: 'localhost:3000' } as any,
      } as any),
    ).toBeNull();
    expect(
      resolveTenantIdentifier({
        headers: { host: 'example.com' } as any,
      } as any),
    ).toEqual({ identifier: 'example.com', source: 'domain' });
  });
});

describe('TenantMiddleware', () => {
  let tenantsService: { resolveActive: jest.Mock };
  let middleware: TenantMiddleware;

  beforeEach(() => {
    tenantsService = { resolveActive: jest.fn() };
    middleware = new TenantMiddleware(tenantsService as any);
  });

  const makeReq = (host: string, header?: string) => ({
    headers: {
      host,
      ...(header !== undefined ? { 'x-tenant-id': header } : {}),
    },
    hostname: host.split(':')[0],
  }) as any;

  it('attaches the tenant, runs next inside the tenant context, and restores context afterwards', async () => {
    const tenant = {
      id: 'tenant-1',
      name: 'Acme',
      slug: 'acme',
      status: 'ACTIVE',
    };
    tenantsService.resolveActive.mockResolvedValue(tenant);
    const req = makeReq('localhost:3000', 'acme');
    let contextTenantId: string | undefined;
    const next = jest.fn(() => {
      contextTenantId = getTenantId();
    });

    await middleware.use(req, {} as any, next);

    expect(tenantsService.resolveActive).toHaveBeenCalledWith('acme');
    expect(req.tenant).toEqual(tenant);
    expect(req.tenantId).toBe('tenant-1');
    expect(contextTenantId).toBe('tenant-1');
    expect(getTenantId()).toBeUndefined();
    expect(next).toHaveBeenCalledWith();
  });

  it('continues without a tenant when no identifier is present', async () => {
    const next = jest.fn();

    await middleware.use(makeReq('localhost:3000'), {} as any, next);

    expect(tenantsService.resolveActive).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith();
  });

  it('forwards an error for an unknown explicit tenant header', async () => {
    tenantsService.resolveActive.mockRejectedValue(new NotFoundException('Tenant not found'));
    const req = makeReq('localhost:3000', 'missing');
    const next = jest.fn();

    await middleware.use(req, {} as any, next);

    expect(next).toHaveBeenCalledWith(expect.any(NotFoundException));
    expect(req.tenant).toBeUndefined();
  });

  it('silently ignores unknown inferred hostnames', async () => {
    tenantsService.resolveActive.mockRejectedValue(new NotFoundException('Tenant not found'));
    const req = makeReq('unknown.sorobanlard.com');
    const next = jest.fn();

    await middleware.use(req, {} as any, next);

    expect(next).toHaveBeenCalledWith();
    expect(req.tenant).toBeUndefined();
  });

  it('propagates suspension errors', async () => {
    tenantsService.resolveActive.mockRejectedValue(
      new ForbiddenException('Tenant is suspended'),
    );
    const next = jest.fn();

    await middleware.use(makeReq('suspended.sorobanlard.com'), {} as any, next);

    expect(next).toHaveBeenCalledWith(expect.any(ForbiddenException));
  });
});
