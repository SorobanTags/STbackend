import { RealtimeService, courseRoom, userRoom } from './realtime.service';

describe('RealtimeService', () => {
  let service: RealtimeService;
  const emit = jest.fn();
  const to = jest.fn().mockReturnValue({ emit });

  beforeEach(() => {
    jest.clearAllMocks();
    service = new RealtimeService();
  });

  it('reports not ready and skips emits before a server is attached', () => {
    expect(service.isReady()).toBe(false);
    expect(service.emitToUser('user-1', 'test', { ok: true })).toBe(false);
    expect(to).not.toHaveBeenCalled();
  });

  it('emits to the user room once attached', () => {
    service.attachServer({ to });
    expect(service.isReady()).toBe(true);

    expect(service.emitToUser('user-1', 'custom:event', { ok: true })).toBe(true);
    expect(to).toHaveBeenCalledWith(userRoom('user-1'));
    expect(emit).toHaveBeenCalledWith('custom:event', { ok: true });
  });

  it('emits enrollment events to the course room', () => {
    service.attachServer({ to });

    service.emitEnrollmentCreated('course-1', {
      id: 'enr-1',
      studentId: 'student-1',
      status: 'ACTIVE',
      enrolledAt: new Date('2026-01-01'),
      course: { title: 'Tailoring 101' },
      student: { name: 'Ada' },
    });

    expect(to).toHaveBeenCalledWith(courseRoom('course-1'));
    expect(emit).toHaveBeenCalledWith('enrollment:created', {
      id: 'enr-1',
      courseId: 'course-1',
      studentId: 'student-1',
      status: 'ACTIVE',
      enrolledAt: new Date('2026-01-01'),
      courseTitle: 'Tailoring 101',
      studentName: 'Ada',
    });
  });

  it('emits notification events with a sanitized payload', () => {
    service.attachServer({ to });
    const createdAt = new Date('2026-01-02');

    service.emitNotification('user-1', {
      id: 'notif-1',
      userId: 'user-1',
      type: 'ENROLLMENT_CONFIRMED',
      title: 'Enrollment confirmed',
      message: 'Welcome',
      data: { courseId: 'course-1' },
      createdAt,
    });

    expect(to).toHaveBeenCalledWith(userRoom('user-1'));
    expect(emit).toHaveBeenCalledWith('notification:new', {
      id: 'notif-1',
      userId: 'user-1',
      type: 'ENROLLMENT_CONFIRMED',
      title: 'Enrollment confirmed',
      message: 'Welcome',
      data: { courseId: 'course-1' },
      read: false,
      createdAt,
    });
  });

  it('detaches the server', () => {
    service.attachServer({ to });
    service.detachServer();
    expect(service.isReady()).toBe(false);
  });
});
