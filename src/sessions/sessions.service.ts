import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';

export interface LiveSession {
  id: string;
  instructorId: string;
  title: string;
  startsAt: Date;
  endsAt: Date;
}

export interface CreateLiveSessionInput {
  instructorId: string;
  title: string;
  startsAt: Date;
  endsAt: Date;
}

export type UpdateLiveSessionInput = Partial<CreateLiveSessionInput>;

@Injectable()
export class SessionsService {
  private readonly sessions: LiveSession[] = [];

  findAll(): LiveSession[] {
    return this.sessions;
  }

  findOne(id: string): LiveSession {
    const session = this.sessions.find((s) => s.id === id);
    if (!session) {
      throw new NotFoundException(`Session ${id} not found`);
    }
    return session;
  }

  /**
   * Dispatches reminder notifications for sessions starting within the
   * configured lead time. Safe to call repeatedly: each session/enrollment
   * pair is marked as reminded so a reminder is never sent twice.
   */
  async sendUpcomingReminders(now: Date = new Date()): Promise<number> {
    const leadMs = this.reminderLeadMinutes * 60 * 1000;
    const windowEnd = new Date(now.getTime() + leadMs);

    const upcoming = await this.sessionsRepository
      .createQueryBuilder('session')
      .where('session.startTime > :now', { now })
      .andWhere('session.startTime <= :windowEnd', { windowEnd })
      .andWhere('session.reminderSentAt IS NULL')
      .getMany();

    let sent = 0;

    for (const session of upcoming) {
      const enrollments = await this.enrollmentsRepository.find({
        where: { courseId: session.courseId },
      });

      for (const enrollment of enrollments) {
        if (enrollment.reminderSentAt) {
          continue;
        }

        await this.notificationsService.create({
          userId: enrollment.userId,
          type: 'session_reminder',
          title: 'Upcoming live session',
          message: `Your live session "${session.title}" starts at ${session.startTime.toISOString()}.`,
          metadata: { sessionId: session.id },
        });

        enrollment.reminderSentAt = new Date();
        await this.enrollmentsRepository.save(enrollment);
        sent += 1;
      }

      session.reminderSentAt = new Date();
      await this.sessionsRepository.save(session);
    }

    if (sent > 0) {
      this.logger.log(`Sent ${sent} live session reminder(s)`);
    }

    return sent;
  }

  create(input: CreateLiveSessionInput): LiveSession {
    this.assertValidRange(input.startsAt, input.endsAt);
    this.assertNoInstructorOverlap(input.instructorId, input.startsAt, input.endsAt);

    const session: LiveSession = {
      id: randomUUID(),
      instructorId: input.instructorId,
      title: input.title,
      startsAt: input.startsAt,
      endsAt: input.endsAt,
    };
    this.sessions.push(session);
    return session;
  }

  update(id: string, input: UpdateLiveSessionInput): LiveSession {
    const session = this.findOne(id);
    const instructorId = input.instructorId ?? session.instructorId;
    const startsAt = input.startsAt ?? session.startsAt;
    const endsAt = input.endsAt ?? session.endsAt;

    this.assertValidRange(startsAt, endsAt);
    this.assertNoInstructorOverlap(instructorId, startsAt, endsAt, id);

    session.instructorId = instructorId;
    session.startsAt = startsAt;
    session.endsAt = endsAt;
    if (input.title !== undefined) {
      session.title = input.title;
    }
    return session;
  }

  private assertValidRange(startsAt: Date, endsAt: Date): void {
    if (startsAt.getTime() >= endsAt.getTime()) {
      throw new ConflictException('Session start time must be before end time');
    }
  }

  private assertNoInstructorOverlap(
    instructorId: string,
    startsAt: Date,
    endsAt: Date,
    excludeSessionId?: string,
  ): void {
    const conflict = this.sessions.find(
      (s) =>
        s.instructorId === instructorId &&
        s.id !== excludeSessionId &&
        startsAt.getTime() < s.endsAt.getTime() &&
        endsAt.getTime() > s.startsAt.getTime(),
    );

    if (conflict) {
      throw new ConflictException({
        statusCode: 409,
        message: `Instructor ${instructorId} already has an overlapping session`,
        conflictingSessionId: conflict.id,
      });
    }
  }
  }
}
