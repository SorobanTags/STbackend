// Issue #248: retry policies at each outbound call site.
import { HttpException, HttpStatus } from '@nestjs/common';
import axios from 'axios';
import { CaptchaService } from '../../modules/auth/captcha.service';
import { CdnService } from '../../modules/uploads/cdn.service';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

const config = (values: Record<string, unknown>) => ({ get: (k: string, d?: unknown) => (k in values ? values[k] : d) }) as any;
const quiet = (svc: any) => {
  for (const level of ['warn', 'error', 'log']) jest.spyOn(svc.logger, level).mockImplementation(() => undefined);
  return svc;
};
const netError = (code: string) => Object.assign(new Error(code), { code });

beforeEach(() => jest.resetAllMocks());

describe('captcha verification retries (#248)', () => {
  const make = () =>
    quiet(new CaptchaService(config({
      CAPTCHA_SECRET_KEY: 'secret',
      CAPTCHA_VERIFY_URL: 'https://captcha.test/verify',
      CAPTCHA_TIMEOUT_MS: 2000,
    }))) as CaptchaService;

  it('retries once after a 503 and then accepts the token', async () => {
    mockedAxios.post
      .mockResolvedValueOnce({ status: 503, data: {} } as any)
      .mockResolvedValueOnce({ status: 200, data: { success: true } } as any);
    await expect(make().verifyBeforeNonce('token', '1.2.3.4')).resolves.toBeUndefined();
    expect(mockedAxios.post).toHaveBeenCalledTimes(2);
  });

  it('retries when the connection never opened', async () => {
    mockedAxios.post
      .mockRejectedValueOnce(netError('ECONNREFUSED'))
      .mockResolvedValueOnce({ status: 200, data: { success: true } } as any);
    await expect(make().verifyBeforeNonce('token', '1.2.3.4')).resolves.toBeUndefined();
  });

  it('does not retry a timeout, since the single-use token may have been consumed', async () => {
    mockedAxios.post.mockRejectedValue(Object.assign(new Error('timeout of 2000ms exceeded'), { code: 'ECONNABORTED' }));
    const error = await make().verifyBeforeNonce('token', '1.2.3.4').catch((e) => e);
    expect((error as HttpException).getStatus()).toBe(HttpStatus.SERVICE_UNAVAILABLE);
    expect(mockedAxios.post).toHaveBeenCalledTimes(1);
  });

  it('reports the provider unavailable after repeated 5xx', async () => {
    mockedAxios.post.mockResolvedValue({ status: 502, data: {} } as any);
    const error = await make().verifyBeforeNonce('token', '1.2.3.4').catch((e) => e);
    expect((error as HttpException).getStatus()).toBe(HttpStatus.SERVICE_UNAVAILABLE);
    expect(mockedAxios.post).toHaveBeenCalledTimes(2);
  });
});

describe('CDN purge retries (#248)', () => {
  const make = () => quiet(new CdnService(config({ CDN_PURGE_URL: 'https://cdn.test/purge', CDN_PURGE_TOKEN: 't' }))) as CdnService;

  it('retries transient failures and completes', async () => {
    mockedAxios.post
      .mockRejectedValueOnce(Object.assign(new Error('Bad Gateway'), { response: { status: 502, headers: {} } }))
      .mockResolvedValueOnce({ status: 200 } as any);
    const request = await make().invalidateCache(['/uploads/a.png']);
    expect(request.status).toBe('completed');
    expect(mockedAxios.post).toHaveBeenCalledTimes(2);
  }, 15_000);

  it('does not retry a rejected purge (4xx)', async () => {
    mockedAxios.post.mockRejectedValue(Object.assign(new Error('Forbidden'), { response: { status: 403, headers: {} } }));
    const request = await make().invalidateCache(['/uploads/a.png']);
    expect(request.status).toBe('failed');
    expect(mockedAxios.post).toHaveBeenCalledTimes(1);
  });
});
