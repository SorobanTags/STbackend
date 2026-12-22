import { RealtimeGateway } from './realtime.gateway';

describe('RealtimeGateway', () => {
  let gateway: RealtimeGateway;
  let jwtService: { verifyAsync: jest.Mock };
  let realtime: { attachServer: jest.Mock };
  let client: any;

  beforeEach(() => {
    jwtService = { verifyAsync: jest.fn() };
    realtime = { attachServer: jest.fn() };
    gateway = new RealtimeGateway(jwtService as any, realtime as any);

    client = {
      id: 'socket-1',
      handshake: { auth: { token: 'jwt-token' }, headers: {} },
      data: {},
      join: jest.fn().mockResolvedValue(undefined),
      leave: jest.fn().mockResolvedValue(undefined),
      emit: jest.fn(),
      disconnect: jest.fn(),
    };
  });

  it('attaches the server during init', () => {
    const server = { to: jest.fn() } as any;
    gateway.afterInit(server);
    expect(realtime.attachServer).toHaveBeenCalledWith(server);
  });

  it('authenticates a valid access token and joins the user room', async () => {
    jwtService.verifyAsync.mockResolvedValue({ sub: 'user-1', role: 'STUDENT' });

    await gateway.handleConnection(client);

    expect(jwtService.verifyAsync).toHaveBeenCalledWith('jwt-token');
    expect(client.data.user).toEqual({ id: 'user-1', role: 'STUDENT' });
    expect(client.join).toHaveBeenCalledWith('user:user-1');
    expect(client.emit).toHaveBeenCalledWith('connected', {
      userId: 'user-1',
      socketId: 'socket-1',
    });
  });

  it('accepts bearer tokens from the Authorization header', async () => {
    client.handshake.auth = {};
    client.handshake.headers = { authorization: 'Bearer header-token' };
    jwtService.verifyAsync.mockResolvedValue({ sub: 'user-2', role: 'INSTRUCTOR' });

    await gateway.handleConnection(client);

    expect(jwtService.verifyAsync).toHaveBeenCalledWith('header-token');
    expect(client.join).toHaveBeenCalledWith('user:user-2');
  });

  it('rejects connections without a token', async () => {
    client.handshake.auth = {};
    client.handshake.headers = {};

    await gateway.handleConnection(client);

    expect(jwtService.verifyAsync).not.toHaveBeenCalled();
    expect(client.emit).toHaveBeenCalledWith('unauthorized', {
      message: 'Missing authentication token',
    });
    expect(client.disconnect).toHaveBeenCalledWith(true);
  });

  it('rejects refresh tokens', async () => {
    jwtService.verifyAsync.mockResolvedValue({ sub: 'user-1', typ: 'refresh' });

    await gateway.handleConnection(client);

    expect(client.disconnect).toHaveBeenCalledWith(true);
    expect(client.emit).toHaveBeenCalledWith('unauthorized', {
      message: 'Invalid access token',
    });
  });

  it('rejects invalid or expired tokens', async () => {
    jwtService.verifyAsync.mockRejectedValue(new Error('jwt expired'));

    await gateway.handleConnection(client);

    expect(client.disconnect).toHaveBeenCalledWith(true);
    expect(client.emit).toHaveBeenCalledWith('unauthorized', {
      message: 'Invalid or expired access token',
    });
  });

  it('subscribes and unsubscribes authenticated sockets to course rooms', async () => {
    client.data.user = { id: 'user-1', role: 'STUDENT' };

    await expect(
      gateway.subscribeToCourse(client, { courseId: ' course-1 ' }),
    ).resolves.toEqual({
      event: 'course:subscribed',
      data: { courseId: 'course-1' },
    });
    expect(client.join).toHaveBeenCalledWith('course:course-1');

    await expect(
      gateway.unsubscribeFromCourse(client, { courseId: 'course-1' }),
    ).resolves.toEqual({
      event: 'course:unsubscribed',
      data: { courseId: 'course-1' },
    });
    expect(client.leave).toHaveBeenCalledWith('course:course-1');
  });

  it('returns errors for unauthenticated or invalid subscriptions', async () => {
    await expect(
      gateway.subscribeToCourse(client, { courseId: 'course-1' }),
    ).resolves.toEqual({
      event: 'error',
      data: { message: 'Unauthenticated socket' },
    });

    client.data.user = { id: 'user-1' };
    await expect(
      gateway.subscribeToCourse(client, { courseId: '   ' }),
    ).resolves.toEqual({
      event: 'error',
      data: { message: 'A valid courseId is required' },
    });
  });

  it('responds to ping with pong', () => {
    expect(gateway.ping()).toEqual({
      event: 'pong',
      data: { timestamp: expect.any(Number) },
    });
  });
});
