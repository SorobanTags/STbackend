import { ConflictException, NotFoundException } from '@nestjs/common';
import { ScheduledTasksService } from './scheduled-tasks.service';

const fakeJob = (running = true) => ({
  running,
  cronTime: { source: '0 0 * * *' },
  start: jest.fn(function (this: any) { this.running = true; }),
  stop: jest.fn(function (this: any) { this.running = false; }),
  fireOnTick: jest.fn(),
  nextDate: () => ({ toJSDate: () => new Date('2026-12-23T00:00:00Z') }),
  nextDates: (n: number) => Array.from({ length: n }, (_, i) => ({ toJSDate: () => new Date(Date.UTC(2026, 11, 23 + i)) })),
  lastDate: () => null,
});

describe('ScheduledTasksService (#203)', () => {
  let jobs: Map<string, any>;
  let registry: any;
  let prisma: any;
  let service: ScheduledTasksService;

  beforeEach(() => {
    jobs = new Map([['purge', fakeJob()], ['digest', fakeJob()]]);
    registry = {
      getCronJobs: () => jobs,
      getCronJob: (name: string) => {
        if (!jobs.has(name)) throw new Error('No Cron Job was found');
        return jobs.get(name);
      },
    };
    prisma = {
      scheduledTaskState: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn().mockResolvedValue(null),
        upsert: jest.fn().mockResolvedValue({}),
      },
      cronJobRun: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
      },
    };
    service = new ScheduledTasksService(registry, prisma);
  });

  it('lists tasks sorted by name with schedule, next run and last run', async () => {
    prisma.cronJobRun.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({
      status: 'SUCCESS', startedAt: new Date(), finishedAt: new Date(), durationMs: 12, error: null,
    });

    const tasks = await service.list();

    expect(tasks.map((t) => t.name)).toEqual(['digest', 'purge']);
    expect(tasks[0]).toEqual(expect.objectContaining({ schedule: '0 0 * * *', active: true, paused: false }));
    expect(tasks[0].nextRunAt).toEqual(new Date('2026-12-23T00:00:00Z'));
    expect(tasks[1].lastRun).toEqual(expect.objectContaining({ status: 'SUCCESS' }));
  });

  it('pauses: stops the job and persists who and why', async () => {
    await service.pause('purge', 'admin-1', 'outage');

    expect(jobs.get('purge').stop).toHaveBeenCalled();
    expect(prisma.scheduledTaskState.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { name: 'purge' },
        update: expect.objectContaining({ paused: true, pausedBy: 'admin-1', reason: 'outage' }),
      }),
    );
  });

  it('resumes: starts the job and clears the pause', async () => {
    jobs.get('purge').running = false;
    await service.resume('purge', 'admin-1');

    expect(jobs.get('purge').start).toHaveBeenCalled();
    expect(prisma.scheduledTaskState.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: { paused: false, pausedBy: null, pausedAt: null, reason: null } }),
    );
  });

  it('re-applies persisted pauses on boot', async () => {
    prisma.scheduledTaskState.findMany.mockResolvedValue([{ name: 'digest', paused: true, pausedAt: new Date() }, { name: 'gone', paused: true }]);

    await service.onApplicationBootstrap();

    expect(jobs.get('digest').stop).toHaveBeenCalled();
    expect(jobs.get('purge').stop).not.toHaveBeenCalled();
  });

  it('triggers a run now, but not while one is in progress', async () => {
    await expect(service.trigger('purge', 'admin-1')).resolves.toEqual(expect.objectContaining({ triggered: true }));
    await new Promise((r) => setImmediate(r));
    expect(jobs.get('purge').fireOnTick).toHaveBeenCalledTimes(1);

    prisma.cronJobRun.findFirst.mockResolvedValue({ startedAt: new Date() });
    await expect(service.trigger('purge', 'admin-1')).rejects.toBeInstanceOf(ConflictException);
  });

  it('404s for unknown tasks', async () => {
    await expect(service.pause('nope', 'admin-1')).rejects.toBeInstanceOf(NotFoundException);
  });
});
