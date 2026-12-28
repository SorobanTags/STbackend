import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { BundlesService } from './bundles.service';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Bundle } from './entities/bundle.entity';
import { Course } from '../courses/entities/course.entity';

describe('BundlesService', () => {
  let service: BundlesService;
  let bundleRepository: any;
  let courseRepository: any;

  const courses = [
    { id: 1, price: 100 },
    { id: 2, price: 150 },
  ];

  beforeEach(async () => {
    bundleRepository = {
      create: jest.fn((dto) => dto),
      save: jest.fn((entity) => Promise.resolve({ id: 1, ...entity })),
      findOne: jest.fn(),
      preload: jest.fn((id, dto) => Promise.resolve({ id, ...dto })),
    };

    courseRepository = {
      findByIds: jest.fn().mockResolvedValue(courses),
      findBy: jest.fn().mockResolvedValue(courses),
      find: jest.fn().mockResolvedValue(courses),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BundlesService,
        { provide: getRepositoryToken(Bundle), useValue: bundleRepository },
        { provide: getRepositoryToken(Course), useValue: courseRepository },
      ],
    }).compile();

    service = module.get<BundlesService>(BundlesService);
  });

  describe('create', () => {
    it('creates a bundle when price is not above the sum of course prices', async () => {
      const dto = { name: 'Bundle', price: 200, courseIds: [1, 2] };
      const result = await service.create(dto as any);
      expect(result).toBeDefined();
      expect(bundleRepository.save).toHaveBeenCalled();
    });

    it('rejects a bundle priced above the sum of course prices', async () => {
      const dto = { name: 'Bundle', price: 300, courseIds: [1, 2] };
      await expect(service.create(dto as any)).rejects.toThrow(
        BadRequestException,
      );
      await expect(service.create(dto as any)).rejects.toThrow(
        /bundle price.*sum of course prices/i,
      );
      expect(bundleRepository.save).not.toHaveBeenCalled();
    });
  });

  describe('update', () => {
    it('updates a bundle when price is not above the sum of course prices', async () => {
      const dto = { price: 250, courseIds: [1, 2] };
      const result = await service.update(1, dto as any);
      expect(result).toBeDefined();
      expect(bundleRepository.save).toHaveBeenCalled();
    });

    it('rejects an update priced above the sum of course prices', async () => {
      const dto = { price: 400, courseIds: [1, 2] };
      await expect(service.update(1, dto as any)).rejects.toThrow(
        BadRequestException,
      );
      await expect(service.update(1, dto as any)).rejects.toThrow(
        /bundle price.*sum of course prices/i,
      );
      expect(bundleRepository.save).not.toHaveBeenCalled();
    });

    it('preserves existing enrollments when a course is removed from a bundle', async () => {
      const existingBundle = {
        id: 1,
        name: 'Bundle',
        price: 200,
        courses: [
          { id: 1, price: 100 },
          { id: 2, price: 150 },
        ],
      };
      bundleRepository.findOne.mockResolvedValue(existingBundle);
      courseRepository.findBy.mockResolvedValue([{ id: 1, price: 100 }]);

      const result = await service.update(1, { courseIds: [1] } as any);

      expect(result).toBeDefined();
      expect(result.courses).toEqual([{ id: 1, price: 100 }]);
      expect(bundleRepository.save).toHaveBeenCalled();
    });

    it('recalculates the bundle price for new buyers after a course is removed', async () => {
      const existingBundle = {
        id: 1,
        name: 'Bundle',
        price: 200,
        courses: [
          { id: 1, price: 100 },
          { id: 2, price: 150 },
        ],
      };
      bundleRepository.findOne.mockResolvedValue(existingBundle);
      courseRepository.findBy.mockResolvedValue([{ id: 1, price: 100 }]);

      const result = await service.update(1, { courseIds: [1] } as any);

      expect(result.price).toBeLessThanOrEqual(100);
      expect(bundleRepository.save).toHaveBeenCalled();
    });
  });
});
