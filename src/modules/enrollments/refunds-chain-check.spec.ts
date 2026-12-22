// Issue #247: a refund is never marked processed without on-chain confirmation.
import { BadRequestException, HttpException, HttpStatus } from '@nestjs/common';
import { RefundStatus } from '@prisma/client';
import { StellarErrorCode, StellarIntegrationError } from '../../common/stellar/stellar-errors';

jest.mock('../../common/stellar/stellar.service', () => ({ StellarService: class {} }));
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { RefundsService } = require('./refunds.service');

describe('RefundsService.process on-chain check (#247)', () => {
  let prisma: any;
  let stellar: any;
  let service: any;

  beforeEach(() => {
    prisma = {
      refund: { findUnique: jest.fn().mockResolvedValue({ id: 'r1', status: RefundStatus.APPROVED, enrollmentId: 'e1', approvedAmount: 10 }), update: jest.fn() },
      enrollment: { findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'e1', amountPaid: 50 }), update: jest.fn() },
      $transaction: jest.fn().mockResolvedValue([{ id: 'r1', status: RefundStatus.PROCESSED }]),
    };
    stellar = { getTransactionStatus: jest.fn() };
    service = new RefundsService(prisma, stellar);
  });

  it('answers 503 and leaves the refund alone when the RPC is down', async () => {
    stellar.getTransactionStatus.mockRejectedValue(
      new StellarIntegrationError(StellarErrorCode.RPC_UNAVAILABLE, 'socket hang up', 'getTransactionStatus'),
    );
    const error = await service.process('r1', 'admin', { txHash: 'a'.repeat(64) }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpException);
    expect(error.getStatus()).toBe(HttpStatus.SERVICE_UNAVAILABLE);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects a transaction the network has never seen', async () => {
    stellar.getTransactionStatus.mockResolvedValue({ status: 'NOT_FOUND', successful: false });
    await expect(service.process('r1', 'admin', { txHash: 'a'.repeat(64) })).rejects.toThrow('not found on-chain');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects a failed transaction', async () => {
    stellar.getTransactionStatus.mockResolvedValue({ status: 'FAILED', successful: false });
    await expect(service.process('r1', 'admin', { txHash: 'a'.repeat(64) })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('processes once the transaction is confirmed', async () => {
    stellar.getTransactionStatus.mockResolvedValue({ status: 'SUCCESS', successful: true });
    await service.process('r1', 'admin', { txHash: 'a'.repeat(64) });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });
});
