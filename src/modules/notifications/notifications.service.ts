import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import * as nodemailer from 'nodemailer';
import { PrismaService } from '../../common/prisma/prisma.service';
import { NotificationType, Prisma } from '@prisma/client';
import { QueueService } from '../../common/queue/queue.service';

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);
  private transporter: nodemailer.Transporter;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly queueService: QueueService,
  ) {
    this.transporter = nodemailer.createTransport({
      host: this.config.get('SMTP_HOST'),
      port: this.config.get<number>('SMTP_PORT', 587),
      secure: false,
      auth: {
        user: this.config.get('SMTP_USER'),
        pass: this.config.get('SMTP_PASS'),
      },
    });
  }

  /**
   * Create an in-app notification and fan it out to email and push.
   *
   * Pass `dedupeKey` when the trigger can fire more than once (e.g. replayed
   * chain events). A repeat for the same user returns the stored notification
   * without sending email or push again.
   */
  async notifyUser(
    userId: string,
    type: NotificationType,
    title: string,
    message: string,
    data?: Record<string, any>,
    dedupeKey?: string,
  ) {
    try {
      let notification;
      try {
        notification = await this.prisma.notification.create({
          data: {
            userId, type, title, message, data: data ?? {},
            ...(dedupeKey ? { dedupeKey } : {}),
          },
        });
      } catch (error) {
        if (
          dedupeKey &&
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
        ) {
          this.logger.debug(`Duplicate notification skipped: ${dedupeKey} for user ${userId}`);
          return await this.prisma.notification.findUnique({
            where: { userId_dedupeKey: { userId, dedupeKey } },
          });
        }
        throw error;
      }

      const preferences = await this.getPreferences(userId);
      const channelState = preferences[type] ?? { email: true, push: true, inApp: true };

      const user = await this.prisma.user.findUnique({ where: { id: userId } });
      let emailJobId: string | undefined;
      if (user?.email && channelState.email) {
        try {
          const job = await this.queueService.enqueueNotificationEmail({
            userId,
            notificationId: notification.id,
            to: user.email,
            subject: title,
            text: message,
            type,
          });
          emailJobId = job.id;
        } catch (error) {
          this.logger.error(`Failed to enqueue email for user ${userId}`, error.message);
        }
      }

      if (channelState.push) {
        await this.sendPushNotification(userId, type, title, message, data);
      }

      return { ...notification, emailJobId };
    } catch (error) {
      this.logger.error(`Failed to notify user ${userId}`, error.message);
    }
  }

  /**
   * Notify all admin users. Used for operational alerts such as exhausted
   * payout retries. Failures are logged and swallowed so callers are never
   * blocked by notification delivery problems.
   */
  async notifyAdmins(
    type: NotificationType,
    title: string,
    message: string,
    data?: Record<string, any>,
  ) {
    try {
      const admins = await this.prisma.user.findMany({
        where: { role: 'ADMIN' },
        select: { id: true },
      });

      await Promise.all(
        admins.map((admin) =>
          this.notifyUser(admin.id, type, title, message, data),
        ),
      );
    } catch (error) {
      this.logger.error('Failed to notify admins', error.message);
    }
  }

  async findForUser(userId: string, unreadOnly = false, page = 1, limit = 20) {
    const where: any = { userId };
    if (unreadOnly) where.read = false;

    const [notifications, total] = await this.prisma.$transaction([
      this.prisma.notification.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.notification.count({ where }),
    ]);

    return { data: notifications, meta: { total, page, limit } };
  }

  async getUnreadCount(userId: string) {
    const count = await this.prisma.notification.count({
      where: { userId, read: false },
    });
    return { count, unreadCount: count };
  }

  async processEmailJob(data: {
    notificationId: string;
    to: string;
    subject: string;
    text: string;
    type: NotificationType;
  }) {
    await this.sendEmail(data.to, data.subject, data.text, data.type);
    await this.prisma.notification.update({
      where: { id: data.notificationId },
      data: { emailSent: true },
    });
  }

  async markRead(id: string, userId: string) {
    const notification = await this.prisma.notification.findUnique({
      where: { id },
    });

    if (!notification) {
      throw new NotFoundException('Notification not found');
    }

    if (notification.userId !== userId) {
      throw new ForbiddenException('You do not have access to this notification');
    }

    let updatedNotification = notification;
    if (!notification.read) {
      updatedNotification = await this.prisma.notification.update({
        where: { id },
        data: { read: true },
      });
    }

    const unreadCount = await this.prisma.notification.count({
      where: { userId, read: false },
    });

    return {
      success: true,
      notification: updatedNotification,
      count: unreadCount,
      unreadCount,
    };
  }

  async markAllRead(userId: string) {
    const result = await this.prisma.notification.updateMany({
      where: { userId, read: false },
      data: { read: true },
    });

    const unreadCount = await this.prisma.notification.count({
      where: { userId, read: false },
    });

    return {
      success: true,
      markedCount: result.count,
      count: unreadCount,
      unreadCount,
    };
  }

  async registerDeviceToken(userId: string, token: string, platform = 'mobile') {
    this.assertValidToken(token);

    const normalized = token.trim();
    const existing = await this.prisma.notificationDeviceToken.findUnique({
      where: { token: normalized },
    });

    if (existing && existing.userId !== userId) {
      await this.prisma.notificationDeviceToken.update({
        where: { id: existing.id },
        data: { userId, isActive: true, platform },
      });
      return { registered: true, token: normalized, userId };
    }

    await this.prisma.notificationDeviceToken.upsert({
      where: { token: normalized },
      update: { userId, isActive: true, platform },
      create: { userId, token: normalized, platform, isActive: true },
    });

    return { registered: true, token: normalized, userId };
  }

  async listActiveTokens(userId: string) {
    const tokens = await this.prisma.notificationDeviceToken.findMany({
      where: { userId, isActive: true },
      select: { token: true, platform: true },
    });

    return tokens;
  }

  async getPreferences(userId: string) {
    await this.ensurePreferenceDefaults(userId);

    const prefs = await this.prisma.notificationPreference.findMany({
      where: { userId },
      orderBy: { type: 'asc' },
    });

    return prefs.reduce((acc, pref) => {
      acc[pref.type] = { email: pref.email, push: pref.push, inApp: pref.inApp };
      return acc;
    }, {} as Record<string, { email: boolean; push: boolean; inApp: boolean }>);
  }

  async updatePreference(userId: string, type: NotificationType, preferences: { email?: boolean; push?: boolean; inApp?: boolean }) {
    this.assertValidNotificationType(type);

    await this.ensurePreferenceDefaults(userId);

    const record = await this.prisma.notificationPreference.upsert({
      where: { userId_type: { userId, type } },
      update: {
        email: preferences.email ?? true,
        push: preferences.push ?? true,
        inApp: preferences.inApp ?? true,
      },
      create: {
        userId,
        type,
        email: preferences.email ?? true,
        push: preferences.push ?? true,
        inApp: preferences.inApp ?? true,
      },
    });

    return record;
  }

  async getCurrentPreferenceSettings(userId: string) {
    return this.getPreferences(userId);
  }

  async updateDigestPreference(userId: string, emailEnabled: boolean) {
    await this.ensurePreferenceDefaults(userId);

    return this.prisma.notificationDigestPreference.upsert({
      where: { userId },
      update: { emailEnabled },
      create: { userId, emailEnabled },
    });
  }

  @Cron('0 0 8 * * *')
  async sendDailyDigest() {
    const users = await this.prisma.notificationDigestPreference.findMany({
      where: { emailEnabled: true },
      include: { user: true },
    });

    for (const entry of users) {
      const since = entry.lastDigestAt ?? new Date(Date.now() - 24 * 60 * 60 * 1000);
      const unreadNotifications = await this.prisma.notification.findMany({
        where: {
          userId: entry.userId,
          read: false,
          createdAt: { gte: since },
        },
        orderBy: { createdAt: 'desc' },
      });

      if (!unreadNotifications.length) {
        continue;
      }

      const html = this.renderDigestTemplate(entry.user.name ?? entry

/* … truncated 7453 chars — edit only what you need near the top … */
