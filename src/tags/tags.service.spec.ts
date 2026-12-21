import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { TagsService } from './tags.service';
import { Tag } from './entities/tag.entity';
import { CourseTag } from '../courses/entities/course-tag.entity';

describe('TagsService', () => {
  let service: TagsService;
  let tagRepo: jest.Mocked<Repository<Tag>>;
  let courseTagRepo: jest.Mocked<Repository<CourseTag>>;
  let dataSource: jest.Mocked<DataSource>;
  let manager: jest.Mocked<EntityManager>;

  beforeEach(async () => {
    manager = {
      findOne: jest.fn(),
      save: jest.fn(),
      delete: jest.fn(),
      update: jest.fn(),
      createQueryBuilder: jest.fn(),
    } as unknown as jest.Mocked<EntityManager>;

    dataSource = {
      transaction: jest.fn(async (cb: (m: EntityManager) => Promise<unknown>) => cb(manager)),
    } as unknown as jest.Mocked<DataSource>;

    tagRepo = {
      findOne: jest.fn(),
      save: jest.fn(),
      delete: jest.fn(),
    } as unknown as jest.Mocked<Repository<Tag>>;

    courseTagRepo = {
      find: jest.fn(),
      save: jest.fn(),
      delete: jest.fn(),
      update: jest.fn(),
    } as unknown as jest.Mocked<Repository<CourseTag>>;

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TagsService,
        { provide: getRepositoryToken(Tag), useValue: tagRepo },
        { provide: getRepositoryToken(CourseTag), useValue: courseTagRepo },
        { provide: DataSource, useValue: dataSource },
      ],
    }).compile();

    service = module.get<TagsService>(TagsService);
  });

  describe('mergeTags', () => {
    it('remaps course tags from duplicate to target and deletes the duplicate atomically', async () => {
      const source = { id: 1, name: 'js' } as Tag;
      const target = { id: 2, name: 'javascript' } as Tag;

      manager.findOne
        .mockResolvedValueOnce(source)
        .mockResolvedValueOnce(target);

      const sourceLinks = [
        { id: 10, courseId: 100, tagId: 1 },
        { id: 11, courseId: 101, tagId: 1 },
      ] as CourseTag[];
      const existingTargetLinks = [{ id: 20, courseId: 100, tagId: 2 }] as CourseTag[];

      manager.find = jest
        .fn()
        .mockResolvedValueOnce(sourceLinks)
        .mockResolvedValueOnce(existingTargetLinks);
      manager.delete = jest.fn().mockResolvedValue({ affected: 1 });
      manager.save = jest.fn().mockResolvedValue(undefined);

      await service.mergeTags(1, 2);

      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
      // Course 100 already has target tag -> its duplicate link is removed
      expect(manager.delete).toHaveBeenCalledWith(CourseTag, { id: 10 });
      // Course 101 does not have target tag -> its link is remapped
      expect(manager.save).toHaveBeenCalledWith(CourseTag, {
        id: 11,
        courseId: 101,
        tagId: 2,
      });
      // Duplicate tag itself is deleted
      expect(manager.delete).toHaveBeenCalledWith(Tag, { id: 1 });
    });

    it('rolls back when an error occurs during the transaction', async () => {
      const source = { id: 1, name: 'js' } as Tag;
      const target = { id: 2, name: 'javascript' } as Tag;

      manager.findOne
        .mockResolvedValueOnce(source)
        .mockResolvedValueOnce(target);
      manager.find = jest.fn().mockResolvedValueOnce([{ id: 10, courseId: 100, tagId: 1 }]);
      manager.delete = jest.fn().mockRejectedValue(new Error('db failure'));

      await expect(service.mergeTags(1, 2)).rejects.toThrow('db failure');
      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    });

    it('throws when source tag does not exist', async () => {
      manager.findOne.mockResolvedValueOnce(null);

      await expect(service.mergeTags(1, 2)).rejects.toThrow();
      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    });

    it('throws when target tag does not exist', async () => {
      manager.findOne
        .mockResolvedValueOnce({ id: 1, name: 'js' } as Tag)
        .mockResolvedValueOnce(null);

      await expect(service.mergeTags(1, 2)).rejects.toThrow();
    });
  });

  describe('renameTag', () => {
    it('renames a tag and persists the new name', async () => {
      const tag = { id: 1, name: 'js' } as Tag;
      manager.findOne.mockResolvedValueOnce(tag);
      manager.save.mockResolvedValueOnce({ ...tag, name: 'javascript' });

      const result = await service.renameTag(1, 'javascript');

      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
      expect(manager.save).toHaveBeenCalledWith(Tag, { ...tag, name: 'javascript' });
      expect(result.name).toBe('javascript');
    });

    it('throws when renaming a non-existent tag', async () => {
      manager.findOne.mockResolvedValueOnce(null);

      await expect(service.renameTag(1, 'javascript')).rejects.toThrow();
    });
  });
});
