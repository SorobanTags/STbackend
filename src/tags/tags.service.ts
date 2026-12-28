import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource } from 'typeorm';
import { Tag } from './tag.entity';
import { CourseTag } from '../courses/course-tag.entity';

@Injectable()
export class TagsService {
  constructor(
    @InjectRepository(Tag)
    private readonly tagRepository: Repository<Tag>,
    @InjectRepository(CourseTag)
    private readonly courseTagRepository: Repository<CourseTag>,
    private readonly dataSource: DataSource,
  ) {}

  async rename(id: number, name: string): Promise<Tag> {
    const tag = await this.tagRepository.findOne({ where: { id } });
    if (!tag) {
      throw new NotFoundException(`Tag ${id} not found`);
    }

    const trimmed = name?.trim();
    if (!trimmed) {
      throw new BadRequestException('Tag name is required');
    }

    const existing = await this.tagRepository.findOne({ where: { name: trimmed } });
    if (existing && existing.id !== tag.id) {
      throw new BadRequestException(`Tag "${trimmed}" already exists`);
    }

    tag.name = trimmed;
    return this.tagRepository.save(tag);
  }

  async merge(sourceId: number, targetId: number): Promise<Tag> {
    if (sourceId === targetId) {
      throw new BadRequestException('Cannot merge a tag into itself');
    }

    return this.dataSource.transaction(async (manager) => {
      const tagRepo = manager.getRepository(Tag);
      const courseTagRepo = manager.getRepository(CourseTag);

      const source = await tagRepo.findOne({ where: { id: sourceId } });
      if (!source) {
        throw new NotFoundException(`Source tag ${sourceId} not found`);
      }

      const target = await tagRepo.findOne({ where: { id: targetId } });
      if (!target) {
        throw new NotFoundException(`Target tag ${targetId} not found`);
      }

      const sourceLinks = await courseTagRepo.find({ where: { tagId: sourceId } });
      const targetLinks = await courseTagRepo.find({ where: { tagId: targetId } });
      const targetCourseIds = new Set(targetLinks.map((link) => link.courseId));

      for (const link of sourceLinks) {
        if (targetCourseIds.has(link.courseId)) {
          // Course already has the target tag; drop the duplicate link.
          await courseTagRepo.delete({ id: link.id });
        } else {
          link.tagId = targetId;
          await courseTagRepo.save(link);
          targetCourseIds.add(link.courseId);
        }
      }

      await tagRepo.delete({ id: sourceId });

      return target;
    });
  }
}
