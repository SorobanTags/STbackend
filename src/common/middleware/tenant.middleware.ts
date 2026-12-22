import { Injectable, NestMiddleware, NotFoundException } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';
import { tenantContext } from '../tenant/tenant-context';
import { TenantsService } from '../../modules/tenants/tenants.service';

export interface TenantIdentifierResolution {
  identifier: string;
  source: 'header' | 'subdomain' | 'domain';
}

function hostnameFromRequest(req: Request): string {
  const rawHost = req.hostname || req.headers?.host || '';
  return String(rawHost).split(':')[0].trim().toLowerCase().replace(/\.$/, '');
}

export function resolveTenantIdentifier(
  req: Partial<Request>,
  baseDomain = process.env.TENANT_BASE_DOMAIN,
): TenantIdentifierResolution | null {
  const headerValue = req.headers?.['x-tenant-id'];
  const header = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  if (typeof header === 'string' && header.trim()) {
    return { identifier: header.trim(), source: 'header' };
  }

  const host = hostnameFromRequest(req as Request);
  if (!host || host === 'localhost' || host === '127.0.0.1' || host.endsWith('.local')) {
    return null;
  }

  const normalizedBase = baseDomain?.trim().toLowerCase();
  if (normalizedBase) {
    if (host === normalizedBase) return null;
    if (host.endsWith(`.${normalizedBase}`)) {
      const prefix = host.slice(0, -(normalizedBase.length + 1));
      const subdomain = prefix.split('.')[0];
      if (subdomain && !['www', 'api', 'app'].includes(subdomain)) {
        return { identifier: subdomain, source: 'subdomain' };
      }
      return null;
    }
    return { identifier: host, source: 'domain' };
  }

  const labels = host.split('.');
  if (labels.length >= 3) {
    if (['www', 'api', 'app'].includes(labels[0])) {
      return null;
    }
    return { identifier: labels[0], source: 'subdomain' };
  }

  return { identifier: host, source: 'domain' };
}

@Injectable()
export class TenantMiddleware implements NestMiddleware {
  constructor(private readonly tenantsService: TenantsService) {}

  async use(req: any, _res: Response, next: NextFunction): Promise<void> {
    const resolution = resolveTenantIdentifier(req);
    if (!resolution) {
      return next();
    }

    try {
      const tenant = await this.tenantsService.resolveActive(resolution.identifier);
      req.tenant = tenant;
      req.tenantId = tenant.id;
      tenantContext.run(
        { tenantId: tenant.id, tenantSlug: tenant.slug },
        () => next(),
      );
    } catch (error) {
      if (
        resolution.source !== 'header' &&
        error instanceof NotFoundException
      ) {
        return next();
      }
      next(error);
    }
  }
}
