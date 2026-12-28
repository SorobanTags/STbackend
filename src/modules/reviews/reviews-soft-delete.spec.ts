// Issue #205: reviews are soft-deleted and drop out of the course rating.
import { ConflictException, NotFoundException } from '@nestjs/common';

jest.mock('../enrollments/enrollments.service', () => ({ EnrollmentsService: class {} }));
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { ReviewsService } = require('./reviews.service');

describe('ReviewsService — soft delete (#205)', () => {
  let prisma: any;
  let tx: any;
  let service: any;

  beforeEach(() => {
    tx = {
      courseReview: {
        create: jest.fn().mockResolvedValue({ id: 'r-new' }),
        update: jest.fn().mockResolvedValue({ id: 'r1' }),
        aggregate: jest.fn().mockResolvedValue({ _avg: { rating: 4 }, _count: { _all: 1 } }),
      },
      course: { update: jest.fn() },
    };
    prisma = {
      course: { findUnique: jest.fn().mockResolvedValue({ id: 'c1', deletedAt: null }) },
      courseReview: { findUnique: jest.fn(), findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      $transaction: jest.fn((arg: any) => (typeof arg === 'function' ? arg(tx) : Promise.all(arg))),
    };
    service = new ReviewsService(prisma, { isEnrolled: jest.fn().mockResolvedValue(true) });
  });

  it('soft-deletes your own review and recomputes the rating without it', async () => {
    prisma.courseReview.findUnique.mockResolvedValue({ id: 'r1', studentId: 's1', deletedAt: null });

    await service.deleteMyReview('s1', 'c1');

    expect(tx.courseReview.update).toHaveBeenCalledWith({
      where: { courseId_studentId: { courseId: 'c1', studentId: 's1' } },
      data: { deletedAt: expect.any(Date), deletedBy: 's1' },
    });
    expect(tx.courseReview.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { courseId: 'c1', deletedAt: null } }),
    );
  });

  it('records which admin removed a review', async () => {
    prisma.courseReview.findUnique.mockResolvedValue({ id: 'r1', courseId: 'c1', deletedAt: null });
    await service.adminDeleteReview('r1', 'admin-7');
    expect(tx.courseReview.update).toHaveBeenCalledWith({
      where: { id: 'r1' },
      data: { deletedAt: expect.any(Date), deletedBy: 'admin-7' },
    });
  });

  it('treats deleted reviews as missing', async () => {
    prisma.courseReview.findUnique.mockResolvedValue({ id: 'r1', studentId: 's1', courseId: 'c1', deletedAt: new Date() });
    await expect(service.deleteMyReview('s1', 'c1')).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.adminDeleteReview('r1')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('lets a student review again after deleting, reusing the row', async () => {
    prisma.courseReview.findUnique.mockResolvedValue({ id: 'r1', studentId: 's1', deletedAt: new Date() });

    await service.create('s1', 'c1', { rating: 5, comment: 'Back again' });

    expect(tx.courseReview.create).not.toHaveBeenCalled();
    expect(tx.courseReview.update).toHaveBeenCalledWith({
      where: { id: 'r1' },
      data: { rating: 5, comment: 'Back again', deletedAt: null, deletedBy: null },
    });
  });

  it('still refuses a second live review', async () => {
    prisma.courseReview.findUnique.mockResolvedValue({ id: 'r1', studentId: 's1', deletedAt: null });
    await expect(service.create('s1', 'c1', { rating: 5 })).rejects.toBeInstanceOf(ConflictException);
  });

  it('hides deleted reviews from course listings', async () => {
    await service.findForCourse('c1');
    expect(prisma.courseReview.findMany.mock.calls[0][0].where).toEqual({ courseId: 'c1', deletedAt: null });
  });
});
