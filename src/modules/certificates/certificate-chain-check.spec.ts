// Issue #247: an RPC outage must not make a valid certificate look missing.
import { StellarErrorCode, StellarIntegrationError } from '../../common/stellar/stellar-errors';

jest.mock('../../common/stellar/stellar.service', () => ({ StellarService: class {} }));
jest.mock('../notifications/notifications.service', () => ({ NotificationsService: class {} }));
jest.mock('../exams/exams.service', () => ({ ExamsService: class {} }));
// uuid ships ESM only, which this jest setup can't load; verify() doesn't use it.
jest.mock('uuid', () => ({ v4: () => '00000000-0000-4000-8000-000000000000' }));
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { CertificatesService } = require('./certificates.service');

describe('CertificatesService.verify on-chain check (#247)', () => {
  let stellar: any;
  let service: any;

  beforeEach(() => {
    stellar = { verifyCertificateOnChain: jest.fn() };
    service = new CertificatesService({} as any, stellar, {} as any, {} as any, {} as any);
    jest.spyOn(service, 'findById').mockResolvedValue({ id: 'CERT-1', isRevoked: false, isFraudHeld: false });
  });

  it('reports CHAIN_UNAVAILABLE (retryable) when the RPC is down', async () => {
    stellar.verifyCertificateOnChain.mockRejectedValue(
      new StellarIntegrationError(StellarErrorCode.RPC_TIMEOUT, 'timeout', 'verifyCertificateOnChain'),
    );
    await expect(service.verify('CERT-1')).resolves.toEqual(
      expect.objectContaining({ status: 'CHAIN_UNAVAILABLE', valid: false, retryable: true, certificate: null }),
    );
  });

  it('still reports NOT_FOUND_ON_CHAIN for a definite no', async () => {
    stellar.verifyCertificateOnChain.mockResolvedValue(false);
    await expect(service.verify('CERT-1')).resolves.toEqual(expect.objectContaining({ status: 'NOT_FOUND_ON_CHAIN' }));
  });

  it('is VALID when the chain confirms it', async () => {
    stellar.verifyCertificateOnChain.mockResolvedValue(true);
    await expect(service.verify('CERT-1')).resolves.toEqual(expect.objectContaining({ status: 'VALID', valid: true }));
  });

  it('does not hide unrelated bugs', async () => {
    stellar.verifyCertificateOnChain.mockRejectedValue(new TypeError('boom'));
    await expect(service.verify('CERT-1')).rejects.toThrow('boom');
  });
});
