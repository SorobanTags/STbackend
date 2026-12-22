// scheduled-tasks.service.ts — issue #203: list, pause, resume and trigger @Cron jobs
import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CronJobStatus } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';

/** The parts of a `cron` CronJob this service uses. */
interface CronJobLike {
  running?: boolean;
  cronTime?: { source?: unknown };
  start(): void;
  stop(): void;
  fireOnTick(): void | Promise<void>;
  nextDate(): { toJSDate(): Date };
  nextDates?(count: number): Array<{ toJSDate(): Date }>;
  lastDate(): Date | null;
}

/** A RUNNING row older than this is treated as dead, not as a run in progress. */
const RUN_IN_PROGRESS_WINDOW_MS = 30 * 60 * 1000;

@Injectable()
export class ScheduledTasksService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ScheduledTasksService.name);

  constructor(
    private readonly registry: SchedulerRegistry,
    private readonly prisma: PrismaService,
  ) {}

  /** Re-apply persisted pauses after the scheduler has started every job. */
  async onApplicationBootstrap(): Promise<void> {
    try {
      const paused = await this.prisma.scheduledTaskState.findMany({ where: { paused: true } });
      for (const state of paused) {
        const job = this.findJob(state.name);
        if (job) {
          job.stop();
          this.logger.warn(`Scheduled task "${state.name}" is paused (since ${state.pausedAt?.toISOString()})`);
        }
      }
    } catch (err) {
      this.logger.error(`Could not restore scheduled task pauses: ${(err as Error).message}`);
    }
  }

  async list() {
    const jobs = this.registry.getCronJobs() as Map<string, CronJobLike>;
    const names = [...jobs.keys()].sort();
    const [states, lastRuns] = await Promise.all([
      this.prisma.scheduledTaskState.findMany({ where: { name: { in: names } } }),
      Promise.all(
        names.map((name) =>
          this.prisma.cronJobRun.findFirst({ where: { jobName: name }, orderBy: { startedAt: 'desc' } }),
        ),
      ),
    ]);
    const stateByName = new Map(states.map((s) => [s.name, s]));
    return names.map((name, i) => this.describe(name, jobs.get(name)!, stateByName.get(name), lastRuns[i]));
  }

  async get(name: string) {
    const job = this.getJobOrThrow(name);
    const [state, recentRuns] = await Promise.all([
      this.prisma.scheduledTaskState.findUnique({ where: { name } }),
      this.prisma.cronJobRun.findMany({ where: { jobName: name }, orderBy: { startedAt: 'desc' }, take: 10 }),
    ]);
    return {
      ...this.describe(name, job, state, recentRuns[0] ?? null),
      upcomingRuns: job.running ? this.safeNextDates(job, 5) : [],
      recentRuns,
    };
  }

  async pause(name: string, adminId: string, reason?: string) {
    const job = this.getJobOrThrow(name);
    job.stop();
    await this.prisma.scheduledTaskState.upsert({
      where: { name },
      create: { name, paused: true, pausedBy: adminId, pausedAt: new Date(), reason: reason ?? null },
      update: { paused: true, pausedBy: adminId, pausedAt: new Date(), reason: reason ?? null },
    });
    this.logger.warn(`Scheduled task "${name}" paused by ${adminId}${reason ? `: ${reason}` : ''}`);
    return this.get(name);
  }

  async resume(name: string, adminId: string) {
    const job = this.getJobOrThrow(name);
    job.start();
    await this.prisma.scheduledTaskState.upsert({
      where: { name },
      create: { name, paused: false },
      update: { paused: false, pausedBy: null, pausedAt: null, reason: null },
    });
    this.logger.log(`Scheduled task "${name}" resumed by ${adminId}`);
    return this.get(name);
  }

  /**
   * Run a job's handler now, outside its schedule. Works on paused jobs too.
   * Refused while a recorded run of the job is still in progress.
   */
  async trigger(name: string, adminId: string) {
    const job = this.getJobOrThrow(name);
    const running = await this.prisma.cronJobRun.findFirst({
      where: {
        jobName: name,
        status: CronJobStatus.RUNNING,
        startedAt: { gte: new Date(Date.now() - RUN_IN_PROGRESS_WINDOW_MS) },
      },
    });
    if (running) {
      throw new ConflictException(`"${name}" is already running (started ${running.startedAt.toISOString()})`);
    }
    this.logger.warn(`Scheduled task "${name}" triggered manually by ${adminId}`);
    // Fire and forget: handlers can run for minutes; progress shows up in cron_job_runs.
    Promise.resolve()
      .then(() => job.fireOnTick())
      .catch((err) => this.logger.error(`Manual run of "${name}" failed: ${(err as Error).message}`));
    return { name, triggered: true, triggeredAt: new Date(), triggeredBy: adminId };
  }

  private describe(
    name: string,
    job: CronJobLike,
    state: { paused: boolean; pausedBy: string | null; pausedAt: Date | null; reason: string | null } | null | undefined,
    lastRun: { status: CronJobStatus; startedAt: Date; finishedAt: Date | null; durationMs: number | null; error: string | null } | null,
  ) {
    const active = Boolean(job.running);
    return {
      name,
      schedule: job.cronTime?.source != null ? String(job.cronTime.source) : null,
      active,
      paused: state?.paused ?? false,
      pausedBy: state?.pausedBy ?? null,
      pausedAt: state?.pausedAt ?? null,
      pauseReason: state?.reason ?? null,
      nextRunAt: active ? this.safeNextDates(job, 1)[0] ?? null : null,
      lastFiredAt: job.lastDate() ?? null,
      lastRun: lastRun
        ? {
            status: lastRun.status,
            startedAt: lastRun.startedAt,
            finishedAt: lastRun.finishedAt,
            durationMs: lastRun.durationMs,
            error: lastRun.error,
          }
        : null,
    };
  }

  private safeNextDates(job: CronJobLike, count: number): Date[] {
    try {
      if (job.nextDates) return job.nextDates(count).map((d) => d.toJSDate());
      return [job.nextDate().toJSDate()];
    } catch {
      return [];
    }
  }

  private findJob(name: string): CronJobLike | null {
    try {
      return this.registry.getCronJob(name) as unknown as CronJobLike;
    } catch {
      return null;
    }
  }

  private getJobOrThrow(name: string): CronJobLike {
    const job = this.findJob(name);
    if (!job) throw new NotFoundException(`No scheduled task named "${name}"`);
    return job;
  }
}
