import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';

@Injectable()
export class WishlistService {
  constructor(private readonly prisma: PrismaService) {}

  async add(studentId: string, courseId: string) {
    const course = await this.prisma.course.findFirst({
      where: { id: courseId, status: 'ACTIVE' },
    });
    if (!course) {
      throw new NotFoundException('Course not found');
    }

    const existing = await this.prisma.wishlistItem.findUnique({
      where: { studentId_courseId: { studentId, courseId } },
    });
    if (existing) {
      return { alreadySaved: true };
    }

    const item = await this.prisma.wishlistItem.create({
      data: { studentId, courseId },
    });
    return { ...item, alreadySaved: false };
  }

  async findAll(studentId: string, page = 1, limit = 20) {
    const safePage = Math.max(1, Math.floor(page) || 1);
    const safeLimit = Math.min(100, Math.max(1, Math.floor(limit) || 20));

    const where = { studentId };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.wishlistItem.findMany({
        where,
        skip: (safePage - 1) * safeLimit,
        take: safeLimit,
        orderBy: { createdAt: 'desc' },
        include: { course: true },
      }),
      this.prisma.wishlistItem.count({ where }),
    ]);

    return {
      data: items,
      meta: {
        total,
        page: safePage,
        limit: safeLimit,
      },
    };
  }

  async remove(studentId: string, courseId: string) {
    const item = await this.prisma.wishlistItem.findUnique({
      where: { studentId_courseId: { studentId, courseId } },
    });
    if (!item) {
      throw new NotFoundException('Wishlist item not found');
    }
    return this.prisma.wishlistItem.delete({ where: { id: item.id } });
  }
}
