import { Test, TestingModule } from '@nestjs/testing';
import { PrismaService } from '../../common/prisma/prisma.service';
import { StellarService } from '../../common/stellar/stellar.service';
import { NotificationsService } from '../notifications/notifications.service';
import { EventsService, EVENT_POLLER_CHECKPOINT_KEY } from './events.service';

describe('EventsService — ledger checkpoint (Issue #80)', () => {
  let service: EventsService;

  const mockPrisma = {
    eventPollerCheckpoint: {
      findUnique: jest.fn(),
      upsert: jest.fn(),
      updateMany: jest.fn(),
    },
    chainEvent: {
      create: jest.fn(),
      findUnique: jest.fn(),
      updateMany: jest.fn(),
    },
    course: {
      updateMany: jest.fn(),
    },
    course: { updateMany: jest.fn() },
    enrollment: { updateMany: jest.fn() },
    user: { findUnique: jest.fn() },
  };

  const mockStellar = {
    getLatestLedger: jest.fn(),
    fetchContractEvents: jest.fn(),
  };

  const mockNotifications = { notifyUser: jest.fn() };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EventsService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: StellarService, useValue: mockStellar },
        { provide: NotificationsService, useValue: mockNotifications },
      ],
    }).compile();

    service = module.get(EventsService);
    jest.clearAllMocks();
    mockPrisma.eventPollerCheckpoint.upsert.mockResolvedValue({});
    mockPrisma.eventPollerCheckpoint.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.chainEvent.create.mockResolvedValue({});
  });

  describe('onModuleInit — resume from checkpoint', () => {
    it('resumes from the persisted ledger instead of the chain tip', async () => {
      mockPrisma.eventPollerCheckpoint.findUnique.mockResolvedValue({
        key: EVENT_POLLER_CHECKPOINT_KEY,
        lastProcessedLedger: 4242,
      });
      mockStellar.getLatestLedger.mockResolvedValue(9999);

      await service.onModuleInit();

      const status = await service.getCheckpointStatus();
      expect(status.lastProcessedLedger).toBe(4242);
      expect(status.resumedFromCheckpoint).toBe(true);
    });

    it('cold-starts near the chain tip and writes an initial checkpoint when none exists', async () => {
      mockPrisma.eventPollerCheckpoint.findUnique.mockResolvedValue(null);
      mockStellar.getLatestLedger.mockResolvedValue(1000);

      await service.onModuleInit();

      const status = await service.getCheckpointStatus();
      expect(status.lastProcessedLedger).toBe(990); // 1000 - COLD_START_LOOKBACK
      expect(status.resumedFromCheckpoint).toBe(false);
      expect(mockPrisma.eventPollerCheckpoint.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { key: EVENT_POLLER_CHECKPOINT_KEY },
        }),
      );
    });

    it('ignores a checkpoint that points past the chain tip (stale / wrong network)', async () => {
      mockPrisma.eventPollerCheckpoint.findUnique.mockResolvedValue({
        key: EVENT_POLLER_CHECKPOINT_KEY,
        lastProcessedLedger: 50_000,
      });
      mockStellar.getLatestLedger.mockResolvedValue(1000);

      await service.onModuleInit();

      const status = await service.getCheckpointStatus();
      expect(status.lastProcessedLedger).toBe(990);
      expect(status.resumedFromCheckpoint).toBe(false);
    });
  });

  describe('pollEvents — checkpoint writes after each poll', () => {
    beforeEach(async () => {
      mockPrisma.eventPollerCheckpoint.findUnique.mockResolvedValue(null);
      mockStellar.getLatestLedger.mockResolvedValue(100);
      await service.onModuleInit();
      jest.clearAllMocks();
      mockPrisma.eventPollerCheckpoint.upsert.mockResolvedValue({});
      mockPrisma.chainEvent.create.mockResolvedValue({});
    });

    it('advances and persists the ledger after processing events', async () => {
      mockStellar.fetchContractEvents.mockResolvedValue([
        { ledger: 105, topic: ['course_registered'], value: 'COURSE-1', txHash: 'a' },
        { ledger: 107, topic: ['course_registered'], value: 'COURSE-2', txHash: 'b' },
      ]);

      await service.pollEvents();

      expect(mockPrisma.eventPollerCheckpoint.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({ lastProcessedLedger: 108 }),
        }),
      );
      const status = await service.getCheckpointStatus();
      expect(status.lastProcessedLedger).toBe(108);
    });

    it('still writes a checkpoint when a poll finds no events', async () => {
      mockStellar.fetchContractEvents.mockResolvedValue([]);

      await service.pollEvents();

      expect(mockPrisma.eventPollerCheckpoint.upsert).toHaveBeenCalledTimes(1);
    });

    it('does not advance the checkpoint when fetchContractEvents rejects, then resumes on the next healthy poll', async () => {
      const loggerErrorSpy = jest
        .spyOn((service as any).logger, 'error')
        .mockImplementation(() => undefined);

      mockStellar.fetchContractEvents.mockRejectedValueOnce(
        new Error('rpc unavailable'),
      );

      await expect(service.pollEvents()).resolves.not.toThrow();

      expect(mockPrisma.eventPollerCheckpoint.upsert).not.toHaveBeenCalled();
      expect(loggerErrorSpy).toHaveBeenCalled();
      const statusAfterFailure = await service.getCheckpointStatus();
      // Unchanged from the cold start (tip 100 - COLD_START_LOOKBACK).
      expect(statusAfterFailure.lastProcessedLedger).toBe(90);

      mockStellar.fetchContractEvents.mockResolvedValueOnce([]);
      await service.pollEvents();

      expect(mockPrisma.eventPollerCheckpoint.upsert).toHaveBeenCalledTimes(1);
      loggerErrorSpy.mockRestore();
    });
  });

  describe('pollEvents — overlap guard', () => {
    it('skips concurrent polls and releases the guard when the active poll settles', async () => {
      mockPrisma.eventPollerCheckpoint.findUnique.mockResolvedValue(null);
      mockStellar.getLatestLedger.mockResolvedValue(100);
      await service.onModuleInit();
      jest.clearAllMocks();
      mockPrisma.eventPollerCheckpoint.upsert.mockResolvedValue({});
      mockPrisma.chainEvent.create.mockResolvedValue({});

      type ContractEvent = {
        ledger: number;
        topic: string[];
        value: string;
        txHash: string;
      };
      let resolveFetch!: (events: ContractEvent[]) => void;
      const pendingFetch = new Promise<ContractEvent[]>((resolve) => {
        resolveFetch = resolve;
      });
      mockStellar.fetchContractEvents
        .mockReturnValueOnce(pendingFetch)
        .mockResolvedValueOnce([]);

      const activePoll = service.pollEvents();
      await Promise.resolve();
      await service.pollEvents();

      expect(mockStellar.fetchContractEvents).toHaveBeenCalledTimes(1);
      expect((await service.getCheckpointStatus()).lastProcessedLedger).toBe(90);

      resolveFetch([
        {
          ledger: 105,
          topic: ['course_registered'],
          value: 'COURSE-1',
          txHash: 'tx-1',
        },
      ]);
      await activePoll;

      expect((await service.getCheckpointStatus()).lastProcessedLedger).toBe(106);

      await service.pollEvents();

      expect(mockStellar.fetchContractEvents).toHaveBeenCalledTimes(2);
    });
  });

  describe('pollEvents — checkpoint write failures do not block polling', () => {
    beforeEach(async () => {
      mockPrisma.eventPollerCheckpoint.findUnique.mockResolvedValue(null);
      mockStellar.getLatestLedger.mockResolvedValue(100);
      await service.onModuleInit();
      jest.clearAllMocks();
      mockPrisma.chainEvent.create.mockResolvedValue({});
    });

    it('swallows the write error, records the failure and keeps advancing in memory', async () => {
      mockStellar.fetchContractEvents.mockResolvedValue([
        { ledger: 110, topic: ['course_registered'], value: 'COURSE-1', txHash: 'a' },
      ]);
      mockPrisma.eventPollerCheckpoint.upsert.mockRejectedValue(new Error('db down'));
      mockPrisma.eventPollerCheckpoint.updateMany.mockResolvedValue({ count: 1 });

      await expect(service.pollEvents()).resolves.not.toThrow();

      const status = await service.getCheckpointStatus();
      expect(status.consecutiveWriteFailures).toBe(1);
      expect(status.lastWriteError).toContain('db down');
      expect(status.healthy).toBe(false);
      // in-memory progress is not lost
      expect(status.lastProcessedLedger).toBe(111);
    });

    it('recovers (failure counter resets) once a later write succeeds', async () => {
      mockStellar.fetchContractEvents.mockResolvedValue([]);
      mockPrisma.eventPollerCheckpoint.upsert
        .mockRejectedValueOnce(new Error('transient'))
        .mockResolvedValueOnce({});
      mockPrisma.eventPollerCheckpoint.updateMany.mockResolvedValue({ count: 1 });

      await service.pollEvents();
      expect((await service.getCheckpointStatus()).consecutiveWriteFailures).toBe(1);

      await service.pollEvents();
      const status = await service.getCheckpointStatus();
      expect(status.consecutiveWriteFailures).toBe(0);
      expect(status.healthy).toBe(true);
    });
  });

  describe('getCheckpointStatus', () => {
    it('reports the persisted ledger from the database', async () => {
      mockPrisma.eventPollerCheckpoint.findUnique.mockResolvedValue({
        key: EVENT_POLLER_CHECKPOINT_KEY,
        lastProcessedLedger: 777,
        lastPolledAt: new Date('2026-08-27T00:00:00Z'),
      });

      const status = await service.getCheckpointStatus();
      expect(status.persistedLedger).toBe(777);
      expect(status.key).toBe(EVENT_POLLER_CHECKPOINT_KEY);
    });
  });

  describe('onModuleInit — failed chain-tip fetch (Issue #16)', () => {
    it('does not call persistCheckpoint when getLatestLedger rejects', async () => {
      mockPrisma.eventPollerCheckpoint.findUnique.mockResolvedValue(null);
      mockStellar.getLatestLedger.mockRejectedValue(new Error('RPC unreachable'));

      await service.onModuleInit();

      expect(mockPrisma.eventPollerCheckpoint.upsert).not.toHaveBeenCalled();
    });

    it('reports resumedFromCheckpoint as false after a failed-tip cold start', async () => {
      mockPrisma.eventPollerCheckpoint.findUnique.mockResolvedValue(null);
      mockStellar.getLatestLedger.mockRejectedValue(new Error('RPC unreachable'));

      await service.onModuleInit();

      const status = await service.getCheckpointStatus();
      expect(status.resumedFromCheckpoint).toBe(false);
    });

    it('pollEvents resolves the tip on the first tick and then persists a checkpoint', async () => {
      mockPrisma.eventPollerCheckpoint.findUnique.mockResolvedValue(null);
      mockStellar.getLatestLedger
        .mockRejectedValueOnce(new Error('RPC unreachable')) // fails during onModuleInit
        .mockResolvedValueOnce(500);                         // succeeds during first pollEvents

      await service.onModuleInit();
      // After failed init, lastProcessedLedger is still 0 → no checkpoint written.
      expect(mockPrisma.eventPollerCheckpoint.upsert).not.toHaveBeenCalled();

      jest.clearAllMocks();
      mockPrisma.eventPollerCheckpoint.upsert.mockResolvedValue({});
      mockPrisma.eventPollerCheckpoint.updateMany.mockResolvedValue({ count: 1 });
      mockStellar.fetchContractEvents.mockResolvedValue([]);

      await service.pollEvents();

      // Should have written checkpoint at 500 - COLD_START_LOOKBACK = 490.
      expect(mockPrisma.eventPollerCheckpoint.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({ lastProcessedLedger: 490 }),
        }),
      );
      const status = await service.getCheckpointStatus();
      expect(status.lastProcessedLedger).toBe(490);
    });
  });

  describe('enrollment sync and event replay (issues #213, #216)', () => {
    const run = (name: string, value: unknown) =>
      (service as any).processEvent({ topic: [name], value, ledger: 1, txHash: 'tx' });

    it('does not count an enrollment again when student_enrolled arrives', async () => {
      await run('student_enrolled', ['course-1', 'GABC', 50]);
      expect(mockPrisma.course.updateMany).not.toHaveBeenCalled();
    });

    it('completes only ACTIVE enrollments and passes a stable dedupe key', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'student-1' });
      await run('course_completed', ['course-1', 'GABC']);
      expect(mockPrisma.enrollment.updateMany.mock.calls[0][0].where).toEqual({
        studentId: 'student-1', courseId: 'course-1', status: 'ACTIVE',
      });
      expect(mockNotifications.notifyUser.mock.calls[0][5]).toBe('course-completed:course-1');
    });

    it('passes a stable dedupe key for certificate_issued', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ id: 'student-1' });
      await run('certificate_issued', ['CERT-1', 'GABC', 'course-1']);
      expect(mockNotifications.notifyUser.mock.calls[0][5]).toBe('certificate-on-chain:CERT-1');
    });
  });

  // ----------------------------------------------------------
  // Issue #212 — no missed events across restarts
  // ----------------------------------------------------------
  describe('restart safety (Issue #212)', () => {
    const ev = (ledger: number, index: number, course = `C-${ledger}-${index}`) => ({
      id: `${ledger}-${index}`,
      pagingToken: `${ledger}-${index}`,
      ledger,
      topic: ['course_paused'],
      value: course,
      txHash: `tx-${ledger}-${index}`,
    });

    beforeEach(async () => {
      mockPrisma.eventPollerCheckpoint.findUnique.mockResolvedValue(null);
      mockStellar.getLatestLedger.mockResolvedValue(100);
      await service.onModuleInit();
      jest.clearAllMocks();
      mockPrisma.eventPollerCheckpoint.upsert.mockResolvedValue({});
      mockPrisma.chainEvent.create.mockResolvedValue({});
      mockPrisma.chainEvent.findUnique.mockResolvedValue(null);
      mockPrisma.chainEvent.updateMany.mockResolvedValue({ count: 1 });
      mockPrisma.course.updateMany.mockResolvedValue({ count: 1 });
    });

    it('follows the cursor across pages so a ledger split between pages is read in full', async () => {
      const firstPage = Array.from({ length: 100 }, (_, i) => ev(95, i));
      const secondPage = [ev(95, 100), ev(95, 101)];
      mockStellar.fetchContractEvents
        .mockResolvedValueOnce(firstPage)
        .mockResolvedValueOnce(secondPage);

      await service.pollEvents();

      expect(mockStellar.fetchContractEvents).toHaveBeenNthCalledWith(1, 90, null);
      expect(mockStellar.fetchContractEvents).toHaveBeenNthCalledWith(2, 96, '95-99');
      expect(mockPrisma.course.updateMany).toHaveBeenCalledTimes(102);
      const status = await service.getCheckpointStatus();
      expect(status.cursor).toBe('95-101');
      expect(mockPrisma.eventPollerCheckpoint.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ update: expect.objectContaining({ lastCursor: '95-101' }) }),
      );
    });

    it('resumes from the persisted cursor after a restart', async () => {
      mockPrisma.eventPollerCheckpoint.findUnique.mockResolvedValue({
        key: EVENT_POLLER_CHECKPOINT_KEY,
        lastProcessedLedger: 96,
        lastCursor: '95-99',
      });
      mockStellar.getLatestLedger.mockResolvedValue(120);
      await service.onModuleInit();
      mockStellar.fetchContractEvents.mockResolvedValue([ev(95, 100)]);

      await service.pollEvents();

      expect(mockStellar.fetchContractEvents).toHaveBeenCalledWith(96, '95-99');
      expect((await service.getCheckpointStatus()).cursor).toBe('95-100');
    });

    it('stops at a failing event and retries it on the next poll instead of skipping it', async () => {
      mockStellar.fetchContractEvents.mockResolvedValue([ev(101, 0), ev(101, 1), ev(102, 0)]);
      mockPrisma.course.updateMany
        .mockResolvedValueOnce({ count: 1 })
        .mockRejectedValueOnce(new Error('db blip'));

      await service.pollEvents();

      // Progress stops after 101-0; the checkpoint still records it.
      expect((await service.getCheckpointStatus()).cursor).toBe('101-0');
      expect(mockPrisma.eventPollerCheckpoint.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ update: expect.objectContaining({ lastCursor: '101-0' }) }),
      );

      mockStellar.fetchContractEvents.mockResolvedValue([ev(101, 1), ev(102, 0)]);
      await service.pollEvents();

      expect(mockStellar.fetchContractEvents).toHaveBeenLastCalledWith(102, '101-0');
      expect((await service.getCheckpointStatus()).cursor).toBe('102-0');
    });

    it('does not apply an event twice when it is replayed after a crash', async () => {
      mockPrisma.chainEvent.findUnique.mockResolvedValue({ eventId: '103-0', processed: true });
      mockStellar.fetchContractEvents.mockResolvedValue([ev(103, 0)]);

      await service.pollEvents();

      expect(mockPrisma.course.updateMany).not.toHaveBeenCalled();
      expect(mockPrisma.chainEvent.create).not.toHaveBeenCalled();
      expect((await service.getCheckpointStatus()).cursor).toBe('103-0');
    });

    it('applies an event that was stored but not finished before a crash', async () => {
      mockPrisma.chainEvent.findUnique.mockResolvedValue({ eventId: '104-0', processed: false });
      mockStellar.fetchContractEvents.mockResolvedValue([ev(104, 0)]);

      await service.pollEvents();

      expect(mockPrisma.chainEvent.create).not.toHaveBeenCalled();
      expect(mockPrisma.course.updateMany).toHaveBeenCalledTimes(1);
      expect(mockPrisma.chainEvent.updateMany).toHaveBeenCalledWith({
        where: { eventId: '104-0' },
        data: { processed: true },
      });
    });

    it('stores new events with their RPC id and marks them processed', async () => {
      mockStellar.fetchContractEvents.mockResolvedValue([ev(105, 2)]);

      await service.pollEvents();

      expect(mockPrisma.chainEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ eventId: '105-2', ledger: 105 }),
      });
      expect(mockPrisma.chainEvent.updateMany).toHaveBeenCalledWith({
        where: { eventId: '105-2' },
        data: { processed: true },
      });
    });

    it('jumps to the oldest retained ledger and records a gap when the checkpoint is too old', async () => {
      mockStellar.fetchContractEvents
        .mockRejectedValueOnce(new Error('startLedger must be within the ledger range: 500 - 9000'))
        .mockResolvedValueOnce([ev(500, 0)]);

      await service.pollEvents();

      expect(mockStellar.fetchContractEvents).toHaveBeenNthCalledWith(2, 500, null);
      const status = await service.getCheckpointStatus();
      expect(status.lastGap).toEqual(
        expect.objectContaining({ fromLedger: 90, toLedger: 499 }),
      );
      expect(status.cursor).toBe('500-0');
      expect(mockPrisma.eventPollerCheckpoint.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({ lastGapFromLedger: 90, lastGapToLedger: 499 }),
        }),
      );
    });

    it('does not treat unrelated RPC errors as a retention gap', async () => {
      mockStellar.fetchContractEvents.mockRejectedValueOnce(new Error('socket hang up'));

      await service.pollEvents();

      const status = await service.getCheckpointStatus();
      expect(status.lastGap).toBeNull();
      expect(status.lastProcessedLedger).toBe(90);
      expect(mockPrisma.eventPollerCheckpoint.upsert).not.toHaveBeenCalled();
    });
  });
});
    });
  });
});
