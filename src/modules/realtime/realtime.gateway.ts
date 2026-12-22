import { Logger, UsePipes, ValidationPipe } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { JwtService } from '@nestjs/jwt';
import { Socket } from 'socket.io';
import {
  courseRoom,
  REALTIME_EVENTS,
  RealtimeEmitter,
  RealtimeService,
  userRoom,
} from './realtime.service';

const allowedOrigins = (process.env.FRONTEND_URL ?? process.env.CORS_ORIGIN ?? 'http://localhost:3000')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

@WebSocketGateway({
  namespace: '/realtime',
  cors: {
    origin: allowedOrigins,
    credentials: true,
  },
})
@UsePipes(new ValidationPipe({ whitelist: true, transform: true }))
export class RealtimeGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect
{
  private readonly logger = new Logger(RealtimeGateway.name);

  @WebSocketServer()
  server: RealtimeEmitter & { sockets: { sockets: Map<string, Socket> } };

  constructor(
    private readonly jwtService: JwtService,
    private readonly realtime: RealtimeService,
  ) {}

  afterInit(server: RealtimeEmitter): void {
    this.realtime.attachServer(server);
  }

  async handleConnection(client: Socket): Promise<void> {
    const token = this.extractToken(client);
    if (!token) {
      this.rejectConnection(client, 'Missing authentication token');
      return;
    }

    try {
      const payload = await this.jwtService.verifyAsync(token);
      if (!payload?.sub || payload?.typ === 'refresh') {
        this.rejectConnection(client, 'Invalid access token');
        return;
      }

      client.data.user = {
        id: payload.sub,
        role: payload.role,
      };
      await client.join(userRoom(payload.sub));
      client.emit('connected', {
        userId: payload.sub,
        socketId: client.id,
      });
    } catch (error) {
      this.logger.warn(`WebSocket authentication failed for ${client.id}: ${(error as Error).message}`);
      this.rejectConnection(client, 'Invalid or expired access token');
    }
  }

  handleDisconnect(client: Socket): void {
    const userId = client.data?.user?.id;
    if (userId) {
      this.logger.debug(`WebSocket disconnected: user=${userId} socket=${client.id}`);
    }
  }

  @SubscribeMessage('course:subscribe')
  async subscribeToCourse(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: { courseId?: string },
  ) {
    const user = client.data?.user;
    const courseId = typeof body?.courseId === 'string' ? body.courseId.trim() : '';
    if (!user) {
      return { event: 'error', data: { message: 'Unauthenticated socket' } };
    }
    if (!courseId || courseId.length > 128) {
      return { event: 'error', data: { message: 'A valid courseId is required' } };
    }

    await client.join(courseRoom(courseId));
    return {
      event: REALTIME_EVENTS.COURSE_SUBSCRIBED,
      data: { courseId },
    };
  }

  @SubscribeMessage('course:unsubscribe')
  async unsubscribeFromCourse(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: { courseId?: string },
  ) {
    const user = client.data?.user;
    const courseId = typeof body?.courseId === 'string' ? body.courseId.trim() : '';
    if (!user) {
      return { event: 'error', data: { message: 'Unauthenticated socket' } };
    }
    if (!courseId) {
      return { event: 'error', data: { message: 'A valid courseId is required' } };
    }

    await client.leave(courseRoom(courseId));
    return {
      event: REALTIME_EVENTS.COURSE_UNSUBSCRIBED,
      data: { courseId },
    };
  }

  @SubscribeMessage('ping')
  ping() {
    return { event: 'pong', data: { timestamp: Date.now() } };
  }

  private extractToken(client: Socket): string | undefined {
    const authToken = client.handshake?.auth?.token;
    if (typeof authToken === 'string' && authToken.trim()) {
      return authToken.replace(/^Bearer\s+/i, '').trim();
    }

    const header = client.handshake?.headers?.authorization;
    if (typeof header === 'string' && header.trim()) {
      return header.replace(/^Bearer\s+/i, '').trim();
    }

    return undefined;
  }

  private rejectConnection(client: Socket, message: string): void {
    client.emit('unauthorized', { message });
    client.disconnect(true);
  }
}
