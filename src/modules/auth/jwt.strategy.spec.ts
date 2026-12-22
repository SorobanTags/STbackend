import { UnauthorizedException, ForbiddenException } from '@nestjs/common';
import { JwtStrategy } from './jwt.strategy';
import { tenantContext } from '../../common/tenant/tenant-context';

describe('JwtStrategy', () => {
  const config = { get: jest.fn().mockReturnValue('access-secret') };
  const prisma = {
    user: {
      findUnique: jest.fn(),
    },
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('maps an access-token payload onto the request user with live DB status', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      stellarAddress: 'GABC',
      googleId: 'google-123',
      role: 'STUDENT',
      isBanned: false,
      isSuspended: false,
      suspendedUntil: null,
    });
    const strategy = new JwtStrategy(config as any, prisma as any);

    await expect(
      strategy.validate({
        sub: 'user-1',
        stellarAddress: 'GABC',
        googleId: 'google-123',
        role: 'STUDENT',
        jti: 'access-jti',
      }),
    ).resolves.toEqual({
      id: 'user-1',
      stellarAddress: 'GABC',
      googleId: 'google-123',
      role: 'STUDENT',
      isBanned: false,
      isSuspended: false,
      jti: 'access-jti',
    });
  });

  it('reflects updated live role when user role changes', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      stellarAddress: 'GABC',
      googleId: 'google-123',
      role: 'INSTRUCTOR',
      isBanned: false,
      isSuspended: false,
      suspendedUntil: null,
    });
    const strategy = new JwtStrategy(config as any, prisma as any);

    const result = await strategy.validate({
      sub: 'user-1',
      role: 'STUDENT',
    });

    expect(result.role).toBe('INSTRUCTOR');
  });

  it('rejects a banned user with ForbiddenException', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      stellarAddress: 'GABC',
      googleId: null,
      role: 'STUDENT',
      isBanned: true,
      isSuspended: false,
      suspendedUntil: null,
    });
    const strategy = new JwtStrategy(config as any, prisma as any);

    await expect(
      strategy.validate({
        sub: 'user-1',
        role: 'STUDENT',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects a currently suspended user with ForbiddenException', async () => {
    const futureDate = new Date(Date.now() + 86400000);
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      stellarAddress: 'GABC',
      googleId: null,
      role: 'STUDENT',
      isBanned: false,
      isSuspended: true,
      suspendedUntil: futureDate,
    });
    const strategy = new JwtStrategy(config as any, prisma as any);

    await expect(
      strategy.validate({
        sub: 'user-1',
        role: 'STUDENT',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('throws UnauthorizedException when user no longer exists in DB', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    const strategy = new JwtStrategy(config as any, prisma as any);

    await expect(
      strategy.validate({
        sub: 'user-999',
        role: 'STUDENT',
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('accepts a user when the token and resolved tenant match', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      stellarAddress: 'GABC',
      googleId: null,
      role: 'STUDENT',
      isBanned: false,
      isSuspended: false,
      suspendedUntil: null,
      tenantId: 'tenant-a',
    });
    const strategy = new JwtStrategy(config as any, prisma as any);

    const result = await tenantContext.run({ tenantId: 'tenant-a', tenantSlug: 'a' }, () =>
      strategy.validate({ sub: 'user-1', role: 'STUDENT', tenantId: 'tenant-a' }),
    );

    expect(result).toMatchObject({ id: 'user-1', tenantId: 'tenant-a' });
    expect(prisma.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ tenantId: true }),
      }),
    );
  });

  it('rejects a user accessing a different resolved tenant', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      stellarAddress: 'GABC',
      googleId: null,
      role: 'STUDENT',
      isBanned: false,
      isSuspended: false,
      suspendedUntil: null,
      tenantId: 'tenant-a',
    });
    const strategy = new JwtStrategy(config as any, prisma as any);

    await expect(
      tenantContext.run({ tenantId: 'tenant-b', tenantSlug: 'b' }, () =>
        strategy.validate({ sub: 'user-1', role: 'STUDENT', tenantId: 'tenant-a' }),
      ),
    ).rejects.toThrow('Token does not belong to the resolved tenant');
  });

  it('requires tenant context for tenant-bound users', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      stellarAddress: 'GABC',
      googleId: null,
      role: 'STUDENT',
      isBanned: false,
      isSuspended: false,
      suspendedUntil: null,
      tenantId: 'tenant-a',
    });
    const strategy = new JwtStrategy(config as any, prisma as any);

    await expect(
      strategy.validate({ sub: 'user-1', role: 'STUDENT', tenantId: 'tenant-a' }),
    ).rejects.toThrow('Tenant context is required');
  });

  it('rejects a refresh token presented as an access token', async () => {
    const strategy = new JwtStrategy(config as any, prisma as any);

    await expect(
      strategy.validate({
        sub: 'user-1',
        familyId: 'family-1',
        generation: 1,
        typ: 'refresh',
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });
});

