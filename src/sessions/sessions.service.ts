import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Session } from './entities/session.entity';
import { Enrollment } from '../enrollments/entities/enrollment.entity';
import { NotificationsService } from '../notifications/notifications.service';

const DEFAULT_REMINDER_LEAD_MINUTES = 15;

@Injectable()
export class SessionsService {
  private readonly logger = new Logger(SessionsService.name);

  constructor(
    @InjectRepository(Session)
    private readonly sessionsRepository: Repository<Session>,
    @InjectRepository(Enrollment)
    private readonly enrollmentsRepository: Repository<Enrollment>,
    private readonly notificationsService: NotificationsService,
  ) {}

  private get reminderLeadMinutes(): number {
    const raw = process.env.SESSION_REMINDER_LEAD_MINUTES;
    const parsed = raw ? Number(raw) : NaN;
    return Number.isFinite(parsed) && parsed > 0
      ? parsed
      : DEFAULT_REMINDER_LEAD_MINUTES;
  }

  async findOne(id: string): Promise<Session> {
    const session = await this.sessionsRepository.findOne({ where: { id } });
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
}
