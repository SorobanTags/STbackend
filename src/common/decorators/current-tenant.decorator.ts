import {
  createParamDecorator,
  ExecutionContext,
  NotFoundException,
} from '@nestjs/common';

export function resolveCurrentTenant(data: string | undefined, ctx: ExecutionContext): unknown {
  const request = ctx.switchToHttp().getRequest();
  const tenant = request.tenant;
  if (!tenant) {
    throw new NotFoundException('No tenant resolved for this request');
  }
  return data ? tenant[data] : tenant;
}

export const CurrentTenant = createParamDecorator(resolveCurrentTenant);
