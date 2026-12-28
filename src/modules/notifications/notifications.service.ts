import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import * as nodemailer from 'nodemailer';
import { PrismaService } from '../../common/prisma/prisma.service';
import { NotificationType, Prisma } from '@prisma/client';
import { QueueService } from '../../common/queue/queue.service';
import { SmsService } from './sms.service';
import { SmsTemplateKey } from '@prisma/client';
import { retry } from '../../common/resilience/retry';

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);
  private transporter: nodemailer.Transporter;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly queueService: QueueService,
    private readonly smsService: SmsService,
  ) {
    if (!this.config.get('SMTP_HOST')) {
      this.logger.error('SMTP_HOST is not configured; email notifications will fail');
    }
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
      const channelState = preferences[type] ?? { email: true, push: true, inApp: true, sms: false };

      const user = await this.prisma.user.findUnique({ where: { id: userId } });
      let emailJobId: string | undefined;
      let emailError: string | undefined;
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
          emailError = error.message;
          this.logger.error(
            `Failed to enqueue email for user ${userId} (notification ${notification.id}): ${error.message}`,
            error.stack,
          );
        }
      }

      if (channelState.push) {
        await this.sendPushNotification(userId, type, title, message, data);
      }

      // Issue #194: Send SMS when enabled in preferences and user has phone number
      if (channelState.sms && user?.phoneNumber && user?.countryCode) {
        try {
          await this.sendNotificationSms(user, type, title, message);
        } catch (error) {
          this.logger.warn(`Failed to send SMS for user ${userId}:`, error.message);
          // Don't throw — SMS is optional and shouldn't block other notifications
        }
      }

      return { ...notification, emailJobId, ...(emailError ? { emailError } : {}) };
    } catch (error) {
      this.logger.error(`Failed to notify user ${userId}: ${error.message}`, error.stack);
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
      acc[pref.type] = { 
        email: pref.email, 
        push: pref.push, 
        inApp: pref.inApp,
        sms: pref.sms ?? false, // Issue #194: Add SMS support
      };
      return acc;
    }, {} as Record<string, { email: boolean; push: boolean; inApp: boolean; sms: boolean }>);
  }

  async updatePreference(userId: string, type: NotificationType, preferences: { email?: boolean; push?: boolean; inApp?: boolean; sms?: boolean }) {
    this.assertValidNotificationType(type);

    await this.ensurePreferenceDefaults(userId);

    const record = await this.prisma.notificationPreference.upsert({
      where: { userId_type: { userId, type } },
      update: {
        email: preferences.email ?? true,
        push: preferences.push ?? true,
        inApp: preferences.inApp ?? true,
        sms: preferences.sms ?? false, // Issue #194: Add SMS support
      },
      create: {
        userId,
        type,
        email: preferences.email ?? true,
        push: preferences.push ?? true,
        inApp: preferences.inApp ?? true,
        sms: preferences.sms ?? false, // Issue #194: Add SMS support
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

      try {
        await this.deliver({
          from: this.config.get('EMAIL_FROM', 'noreply@sorobanlard.com'),
          to: recipient,
          subject: 'Your daily SorobanLard digest',
          text: `You have ${unreadNotifications.length} unread updates.`,
          html,
        });
        await this.prisma.notificationDigestPreference.update({
          where: { id: entry.id },
          data: { lastDigestAt: new Date() },
        });
        this.logger.log(`Digest email sent to ${recipient}`);
      } catch (error) {
        this.logger.error(`Digest email failed for ${recipient}: ${error.message}`, error.stack);
      }
    }
  }

  /** Emails a generated invoice PDF to the student. */
  async sendInvoiceEmail(
    to: string,
    invoiceNumber: number,
    courseTitle: string,
    pdfBuffer: Buffer,
  ): Promise<boolean> {
    const platformName = this.config.get('PLATFORM_NAME', 'SorobanLard');
    try {
      await this.deliver({
        from: this.config.get('EMAIL_FROM', 'noreply@sorobanlard.com'),
        to,
        subject: `🧾 ${platformName} — Invoice #${invoiceNumber}`,
        text: `Thank you for your purchase of "${courseTitle}". Your invoice #${invoiceNumber} is attached.`,
        html: `
          <div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px;">
            <h2 style="color:#059669;">${platformName}</h2>
            <p style="color:#444;line-height:1.6;">
              Thank you for your purchase of "${courseTitle}". Your invoice #${invoiceNumber} is attached.
            </p>
          </div>
        `,
        attachments: [
          {
            filename: `invoice-${invoiceNumber}.pdf`,
            content: pdfBuffer,
            contentType: 'application/pdf',
          },
        ],
      });
      return true;
    } catch (error) {
      this.logger.error(`Invoice email failed to ${to}: ${error.message}`, error.stack);
      return false;
    }
  }

  private async sendPushNotification(
    userId: string,
    type: NotificationType,
    title: string,
    message: string,
    data?: Record<string, any>,
  ) {
    const payload = this.buildPushPayload(type, title, message, data);
    const tokens = await this.listActiveTokens(userId);

    if (!tokens.length) {
      this.logger.debug(`No active push tokens for user ${userId}`);
      return;
    }

    const serverKey = this.config.get<string>('FIREBASE_SERVER_KEY');
    if (!serverKey) {
      this.logger.warn(`Push delivery skipped for ${userId}: FIREBASE_SERVER_KEY is not configured`);
      return;
    }

    const fcmUrl = this.config.get<string>('FIREBASE_FCM_URL', 'https://fcm.googleapis.com/fcm/send');

    for (const tokenEntry of tokens) {
      try {
        // FCM asks clients to retry 429/5xx with backoff and Retry-After (#248).
        await retry(
          async () => {
            const response = await fetch(fcmUrl, {
              method: 'POST',
              headers: {
                Authorization: `key=${serverKey}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                to: tokenEntry.token,
                notification: payload.notification,
                data: payload.data,
              }),
            });
            if (!response.ok) {
              throw Object.assign(new Error(`FCM returned ${response.status}`), {
                response: { status: response.status, headers: response.headers },
              });
            }
          },
          { label: 'fcm.send', attempts: 3, baseDelayMs: 500, maxDelayMs: 10_000, deadlineMs: 15_000, logger: this.logger },
        );

        this.logger.log(`Push delivered for ${userId} via ${tokenEntry.platform ?? 'mobile'}`);
      } catch (error) {
        this.logger.error(`Push delivery failed for ${userId}: ${error.message}`, error.stack);
      }
    }
  }

  private buildPushPayload(type: NotificationType, title: string, message: string, data?: Record<string, any>) {
    const baseData = {
      type,
      ...(data ?? {}),
    };

    return {
      notification: {
        title,
        body: message,
      },
      data: {
        ...baseData,
        click_action: 'FLUTTER_NOTIFICATION_CLICK',
      },
    };
  }

  private assertValidToken(token: string) {
    if (!token || !/^[A-Za-z0-9:_-]{10,}$/.test(token.trim())) {
      throw new BadRequestException('Device token must be a non-empty Firebase-like token');
    }
  }

  private assertValidNotificationType(type: NotificationType) {
    if (!Object.values(NotificationType).includes(type as NotificationType)) {
      throw new BadRequestException('Invalid notification type identifier');
    }
  }

  private async ensurePreferenceDefaults(userId: string) {
    const availableTypes = Object.values(NotificationType);
    const existing = await this.prisma.notificationPreference.findMany({
      where: { userId },
      select: { type: true },
    });
    const existingTypes = new Set(existing.map((item) => item.type));

    for (const type of availableTypes) {
      if (!existingTypes.has(type as NotificationType)) {
        await this.prisma.notificationPreference.create({
          data: {
            userId,
            type: type as NotificationType,
            email: true,
            push: true,
            inApp: true,
          },
        });
      }
    }

    const digestPreference = await this.prisma.notificationDigestPreference.findUnique({
      where: { userId },
    });
    if (!digestPreference) {
      await this.prisma.notificationDigestPreference.create({
        data: { userId, emailEnabled: true },
      });
    }
  }

  private renderDigestTemplate(userName: string, notifications: Array<{ title: string; message: string }>) {
    const items = notifications
      .map((item) => `<li style="margin-bottom:8px;"><strong>${item.title}</strong><div>${item.message}</div></li>`)
      .join('');

    return `
      <div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px;">
        <h2 style="color:#059669;">Hi ${userName}</h2>
        <p>You have ${notifications.length} unread updates waiting for you.</p>
        <ul>${items}</ul>
      </div>
    `;
  }

  /** Sends mail, treating recipients refused by the SMTP server as a failure. */
  private async deliver(options: nodemailer.SendMailOptions): Promise<void> {
    const info = await this.transporter.sendMail(options);
    if (info?.rejected?.length) {
      throw new Error(`SMTP server rejected ${info.rejected.length} recipient(s)`);
    }
  }

  private async sendEmail(
    to: string,
    subject: string,
    text: string,
    type: NotificationType,
  ) {
    const platformName = this.config.get('PLATFORM_NAME', 'SorobanLard');
    const emoji: Partial<Record<NotificationType, string>> = {
      COURSE_APPROVED: '✅',
      COURSE_REJECTED: '📝',
      ENROLLMENT_CONFIRMED: '🎓',
      COURSE_COMPLETED: '🏆',
      CERTIFICATE_ISSUED: '🎓',
      CERTIFICATE_REVOKED: '❌',
      ASSIGNMENT_APPROVED: '✅',
      ASSIGNMENT_REJECTED: '🔄',
      ASSIGNMENT_SUBMITTED: '📋',
      PAYMENT_RECEIVED: '💰',
      NEW_ENROLLMENT: '👋',
      DISPUTE_FILED: '⚠️',
      DISPUTE_RESOLVED: '✅',
      KYC_APPROVED: '🪪',
      KYC_REJECTED: '❌',
      PAYOUT_PROCESSED: '💸',
      PAYOUT_SCHEDULED: '📅',
    };

    await this.deliver({
        from: this.config.get('EMAIL_FROM', 'noreply@sorobanlard.com'),
        to,
        subject: `${emoji[type] ?? '📬'} ${platformName} — ${subject}`,
        text,
        html: `
          <div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px;">
            <h2 style="color:#059669;">${platformName}</h2>
            <p style="color:#444;line-height:1.6;">${text}</p>
            <hr style="border:none;border-top:1px solid #eee;margin:24px 0;" />
            <small style="color:#999;">
              You're receiving this because you have an account on ${platformName}.
            </small>
          </div>
        `,
    });
  }
}

  /**
   * Issue #194: Sends an SMS notification based on the notification type.
   * Maps notification types to appropriate SMS templates with context-specific data.
   */
  private async sendNotificationSms(
    user: any, // Prisma User with phoneNumber, countryCode
    type: NotificationType,
    title: string,
    message: string,
  ): Promise<void> {
    // Map notification types to SMS templates
    const templateMapping: Record<NotificationType, { template: SmsTemplateKey; data: Record<string, string | number> } | null> = {
      ENROLLMENT_CONFIRMED: {
        template: 'ENROLLMENT_CONFIRMED',
        data: { name: user.name ?? 'Student', courseTitle: title },
      },
      PAYMENT_RECEIVED: {
        template: 'PAYMENT_RECEIVED',
        data: { name: user.name ?? 'Student', amount: '(see email)', courseTitle: title },
      },
      ACCOUNT_VERIFICATION: {
        template: 'ACCOUNT_VERIFICATION',
        data: { name: user.name ?? 'User', code: '(see email)', minutes: '15' },
      },
      PASSWORD_RESET: {
        template: 'PASSWORD_RESET',
        data: { name: user.name ?? 'User', code: '(see email)', minutes: '30' },
      },
      // For other notification types, fall back to generic alert
      COURSE_APPROVED: {
        template: 'GENERIC_ALERT',
        data: { message: `Your course "${title}" has been approved!` },
      },
      COURSE_REJECTED: {
        template: 'GENERIC_ALERT',
        data: { message: `Your course requires revision. Check your email for details.` },
      },
      COURSE_COMPLETED: {
        template: 'GENERIC_ALERT',
        data: { message: `Congratulations on completing "${title}"!` },
      },
      CERTIFICATE_ISSUED: {
        template: 'GENERIC_ALERT',
        data: { message: `Your certificate for "${title}" is ready to download.` },
      },
      CERTIFICATE_REVOKED: {
        template: 'GENERIC_ALERT',
        data: { message: `Certificate notice: check your email for details.` },
      },
      ASSIGNMENT_APPROVED: {
        template: 'GENERIC_ALERT',
        data: { message: `Your assignment for "${title}" has been approved!` },
      },
      ASSIGNMENT_REJECTED: {
        template: 'GENERIC_ALERT',
        data: { message: `Your assignment requires revision. Please resubmit.` },
      },
      ASSIGNMENT_SUBMITTED: {
        template: 'GENERIC_ALERT',
        data: { message: `Your assignment for "${title}" has been submitted.` },
      },
      NEW_ENROLLMENT: {
        template: 'GENERIC_ALERT',
        data: { message: `New student enrolled in your course "${title}"!` },
      },
      DISPUTE_FILED: {
        template: 'GENERIC_ALERT',
        data: { message: `A dispute has been filed. Check your email for details.` },
      },
      DISPUTE_RESOLVED: {
        template: 'GENERIC_ALERT',
        data: { message: `Your dispute has been resolved. Check your email.` },
      },
      KYC_APPROVED: {
        template: 'GENERIC_ALERT',
        data: { message: `Your KYC verification has been approved.` },
      },
      KYC_REJECTED: {
        template: 'GENERIC_ALERT',
        data: { message: `Your KYC verification requires attention. Check your email.` },
      },
      PAYOUT_PROCESSED: {
        template: 'GENERIC_ALERT',
        data: { message: `Your payout has been processed. Check email for details.` },
      },
      PAYOUT_SCHEDULED: {
        template: 'GENERIC_ALERT',
        data: { message: `Your payout has been scheduled. You'll receive funds soon.` },
      },
    };

    const mapping = templateMapping[type];
    if (!mapping) {
      this.logger.warn(`No SMS template mapping for notification type: ${type}`);
      return;
    }

    try {
      await this.smsService.sendSms({
        phoneNumber: user.phoneNumber,
        countryCode: user.countryCode,
        userId: user.id,
        templateKey: mapping.template,
        templateData: mapping.data,
      });
      this.logger.debug(`SMS sent to ${user.phoneNumber} for notification type ${type}`);
    } catch (error) {
      this.logger.error(`SMS send failed for user ${user.id}:`, error.message);
      throw error;
    }
  }
