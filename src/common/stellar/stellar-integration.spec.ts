// Issue #247: Stellar/Soroban integration error handling.
import { HttpStatus } from '@nestjs/common';
import { SorobanRpc } from '@stellar/stellar-sdk';
import { StellarService } from './stellar.service';
import {
  StellarErrorCode, StellarIntegrationError, classifyStellarError, parseContractErrorCode,
} from './stellar-errors';

describe('classifyStellarError (#247)', () => {
  it.each([
    [new Error('HostError: Error(Contract, #4)'), StellarErrorCode.CONTRACT_ERROR, false],
    [new Error('startLedger must be within the ledger range: 51200 - 172000'), StellarErrorCode.LEDGER_OUT_OF_RANGE, false],
    [Object.assign(new Error('Too Many Requests'), { response: { status: 429 } }), StellarErrorCode.RATE_LIMITED, true],
    [Object.assign(new Error('timeout of 30000ms exceeded'), { code: 'ECONNABORTED' }), StellarErrorCode.RPC_TIMEOUT, true],
    [Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }), StellarErrorCode.RPC_UNAVAILABLE, true],
    [Object.assign(new Error('Bad Gateway'), { response: { status: 502 } }), StellarErrorCode.RPC_UNAVAILABLE, true],
    [Object.assign(new Error('bad request'), { response: { status: 400 } }), StellarErrorCode.INVALID_REQUEST, false],
    [new Error('Simulation error: wasm trap'), StellarErrorCode.SIMULATION_FAILED, false],
    [new Error('RPC unavailable'), StellarErrorCode.UNKNOWN, true],
  ])('%s → %s', (error, code, retryable) => {
    const result = classifyStellarError(error, 'op');
    expect(result.code).toBe(code);
    expect(result.retryable).toBe(retryable);
    expect(result.message).toBe((error as Error).message); // original message preserved
  });

  it('extracts the contract error code and maps to HTTP', () => {
    expect(parseContractErrorCode('Error(Contract, #12)')).toBe(12);
    const e = classifyStellarError(new Error('Simulation error: Error(Contract, #7)'), 'op');
    expect(e.details.contractErrorCode).toBe(7);
    expect(e.httpStatus).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
    expect(e.toHttpException().getResponse()).toEqual(expect.objectContaining({ code: 'CONTRACT_ERROR', contractErrorCode: 7, retryable: false }));
    const down = classifyStellarError(Object.assign(new Error('down'), { code: 'ECONNREFUSED' }), 'op', 3);
    expect(down.toHttpException().getStatus()).toBe(HttpStatus.SERVICE_UNAVAILABLE);
    expect(down.toHttpException().getResponse()).toEqual(expect.objectContaining({ retryable: true, message: expect.stringMatching(/try again/) }));
    expect(classifyStellarError(new Error('weird'), 'op').httpStatus).toBe(HttpStatus.BAD_GATEWAY);
  });
});

describe('StellarService error handling (#247)', () => {
  let rpc: any;
  let service: StellarService;

  beforeEach(() => {
    rpc = { getEvents: jest.fn(), getTransaction: jest.fn(), simulateTransaction: jest.fn(), getLatestLedger: jest.fn() };
    service = new StellarService({ get: () => undefined } as any);
    Object.assign(service as any, {
      rpcClient: rpc,
      contractId: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
      networkPassphrase: 'Test SDF Network ; September 2015',
      baseRetryDelayMs: 1,
    });
    jest.spyOn((service as any).logger, 'warn').mockImplementation(() => undefined);
    jest.spyOn((service as any).logger, 'error').mockImplementation(() => undefined);
  });

  it('does not retry an out-of-range ledger and keeps the RPC message for the poller', async () => {
    rpc.getEvents.mockRejectedValue(new Error('startLedger must be within the ledger range: 100 - 200'));
    const error = await service.fetchContractEvents(5).catch((e) => e);
    expect(rpc.getEvents).toHaveBeenCalledTimes(1);
    expect(error).toBeInstanceOf(StellarIntegrationError);
    expect(error.code).toBe(StellarErrorCode.LEDGER_OUT_OF_RANGE);
    expect(error.message).toMatch(/ledger range: 100 - 200/);
  });

  it('retries transient RPC failures and reports attempts', async () => {
    rpc.getLatestLedger.mockRejectedValue(Object.assign(new Error('503'), { response: { status: 503 } }));
    const error = await service.getLatestLedger().catch((e) => e);
    expect(rpc.getLatestLedger).toHaveBeenCalledTimes(3);
    expect(error.code).toBe(StellarErrorCode.RPC_UNAVAILABLE);
    expect(error.details.attempts).toBe(3);
  });

  describe('getTransactionStatus', () => {
    const hash = 'a'.repeat(64);

    it('reports NOT_FOUND as unsuccessful rather than null', async () => {
      rpc.getTransaction.mockResolvedValue({ status: SorobanRpc.Api.GetTransactionStatus.NOT_FOUND });
      await expect(service.getTransactionStatus(hash)).resolves.toEqual({ status: 'NOT_FOUND', successful: false });
    });

    it('throws when the RPC is down instead of returning null', async () => {
      rpc.getTransaction.mockRejectedValue(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }));
      await expect(service.getTransactionStatus(hash)).rejects.toMatchObject({ code: StellarErrorCode.RPC_UNAVAILABLE, retryable: true });
    });

    it('rejects malformed hashes without calling the RPC', async () => {
      await expect(service.getTransactionStatus('not-a-hash')).rejects.toMatchObject({ code: StellarErrorCode.INVALID_REQUEST });
      expect(rpc.getTransaction).not.toHaveBeenCalled();
    });
  });

  describe('on-chain checks', () => {
    it('returns the contract answer', async () => {
      jest.spyOn(service, 'simulateCall').mockResolvedValue(true);
      await expect(service.verifyCertificateOnChain('CERT-1')).resolves.toBe(true);
    });

    it('treats a contract rejection as a definite "no"', async () => {
      jest.spyOn(service, 'simulateCall').mockRejectedValue(classifyStellarError(new Error('Error(Contract, #2)'), 'x'));
      await expect(service.verifyCertificateOnChain('CERT-1')).resolves.toBe(false);
    });

    it('throws when the chain could not be asked, instead of answering false', async () => {
      jest.spyOn(service, 'simulateCall').mockRejectedValue(classifyStellarError(Object.assign(new Error('down'), { code: 'ECONNREFUSED' }), 'x'));
      await expect(service.verifyCertificateOnChain('CERT-1')).rejects.toMatchObject({ code: StellarErrorCode.RPC_UNAVAILABLE });
    });

    it('answers false for a malformed student address', async () => {
      const simulate = jest.spyOn(service, 'simulateCall');
      await expect(service.isEnrolledOnChain('not-an-address', 'C1')).resolves.toBe(false);
      expect(simulate).not.toHaveBeenCalled();
    });
  });
});
