import { Injectable, Logger } from '@nestjs/common';

export interface RealtimeEmitter {
  to(room: string | string[]): {
    emit(event: string, payload?: unknown): boolean;
  };
}

export const REALTIME_EVENTS = {
  NOTIFICATION_NEW: 'notification:new',
  ENROLLMENT_CREATED: 'enrollment:created',
  COURSE_SUBSCRIBED: 'course:subscribed',
  COURSE_UNSUBSCRIBED: 'course:unsubscribed',
} as const;

export const userRoom = (userId: string) => `user:${userId}`;
export const courseRoom = (courseId: string) => `course:${courseId}`;

@Injectable()
export class RealtimeService {
  private readonly logger = new Logger(RealtimeService.name);
  private server: RealtimeEmitter | null = null;

  attachServer(server: RealtimeEmitter): void {
    this.server = server;
    this.logger.log('Realtime WebSocket server attached');
  }

  detachServer(): void {
    this.server = null;
  }

  isReady(): boolean {
    return this.server !== null;
  }

  emitToUser(userId: string, event: string, payload: unknown): boolean {
    return this.emitToRoom(userRoom(userId), event, payload);
  }

  emitToCourse(courseId: string, event: string, payload: unknown): boolean {
    return this.emitToRoom(courseRoom(courseId), event, payload);
  }

  emitToRoom(room: string, event: string, payload: unknown): boolean {
    if (!this.server) {
      this.logger.debug(`Realtime server unavailable; skipping "${event}" to ${room}`);
      return false;
    }
    this.server.to(room).emit(event, payload);
    return true;
  }

  emitNotification(userId: string, notification: Record<string, any>): boolean {
    return this.emitToUser(userId, REALTIME_EVENTS.NOTIFICATION_NEW, {
      id: notification.id,
      userId: notification.userId ?? userId,
      type: notification.type,
      title: notification.title,
      message: notification.message,
      data: notification.data ?? {},
      read: notification.read ?? false,
      createdAt: notification.createdAt,
    });
  }

  emitEnrollmentCreated(courseId: string, enrollment: Record<string, any>): boolean {
    return this.emitToCourse(courseId, REALTIME_EVENTS.ENROLLMENT_CREATED, {
      id: enrollment.id,
      courseId,
      studentId: enrollment.studentId,
      status: enrollment.status,
      enrolledAt: enrollment.enrolledAt,
      ...(enrollment.course?.title ? { courseTitle: enrollment.course.title } : {}),
      ...(enrollment.student?.name ? { studentName: enrollment.student.name } : {}),
    });
  }
}
