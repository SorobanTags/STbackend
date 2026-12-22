import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

export const REQUIRED_TENANT_KEY = 'requiresTenant';

export const RequireTenant = () => SetMetadata(REQUIRED_TENANT_KEY, true);

@Injectable()
export class TenantGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<boolean>(REQUIRED_TENANT_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (!required) {
      return true;
    }

    const request = context.switchToHttp().getRequest();
    if (!request?.tenantId) {
      throw new BadRequestException(
        'Tenant context is required; provide X-Tenant-Id or use a tenant subdomain.',
      );
    }

    return true;
  }
}
