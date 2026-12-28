import { createServer, get, Server } from 'http';
import { AddressInfo } from 'net';
import { createShutdownHandler, shutdownState } from './graceful-shutdown';

describe('createShutdownHandler', () => {
  const logger = { log: jest.fn(), error: jest.fn() };
  let server: Server;

  beforeEach(() => {
    shutdownState.draining = false;
  });
  afterEach(() => {
    shutdownState.draining = false;
    server?.closeAllConnections();
    server?.close();
  });

  it('finishes in-flight requests before closing the app, once', async () => {
    const events: string[] = [];
    let started: () => void;
    const inFlight = new Promise<void>((resolve) => (started = resolve));
    server = createServer((_req, res) => {
      started();
      setTimeout(() => {
        events.push('response');
        res.end('ok');
      }, 100);
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const status = new Promise<number>((resolve, reject) => {
      get({ port: (server.address() as AddressInfo).port }, (res) => {
        res.resume();
        resolve(res.statusCode);
      }).on('error', reject);
    });
    await inFlight;

    const close = jest.fn(async () => {
      events.push('close');
    });
    const exit = jest.fn();
    const handler = createShutdownHandler(
      { getHttpServer: () => server, close },
      { drainDelayMs: 0, timeoutMs: 5000, logger, exit },
    );
    const done = handler('SIGTERM');
    await handler('SIGTERM');
    expect(shutdownState.draining).toBe(true);
    await done;

    expect(await status).toBe(200);
    expect(events).toEqual(['response', 'close']);
    expect(exit.mock.calls).toEqual([[0]]);
  });

  it('forces a non-zero exit when shutdown hangs', async () => {
    server = createServer();
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const code = await new Promise<number>((exit) => {
      void createShutdownHandler(
        { getHttpServer: () => server, close: () => new Promise(() => undefined) },
        { drainDelayMs: 0, timeoutMs: 50, logger, exit },
      )('SIGTERM');
    });
    expect(code).toBe(1);
  });
});
