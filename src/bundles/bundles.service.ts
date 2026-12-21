import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Bundle } from './entities/bundle.entity';
import { Course } from '../courses/entities/course.entity';
import { CreateBundleDto } from './dto/create-bundle.dto';
import { UpdateBundleDto } from './dto/update-bundle.dto';

@Injectable()
export class BundlesService {
  constructor(
    @InjectRepository(Bundle)
    private readonly bundleRepository: Repository<Bundle>,
    @InjectRepository(Course)
    private readonly courseRepository: Repository<Course>,
  ) {}

  async create(createBundleDto: CreateBundleDto): Promise<Bundle> {
    const courses = await this.resolveCourses(createBundleDto.courseIds);
    this.validateBundlePrice(createBundleDto.price, courses);

    const bundle = this.bundleRepository.create({
      ...createBundleDto,
      courses,
    });
    return this.bundleRepository.save(bundle);
  }

  async findAll(): Promise<Bundle[]> {
    return this.bundleRepository.find({ relations: ['courses'] });
  }

  async findOne(id: string): Promise<Bundle> {
    const bundle = await this.bundleRepository.findOne({
      where: { id },
      relations: ['courses'],
    });
    if (!bundle) {
      throw new NotFoundException(`Bundle with id ${id} not found`);
    }
    return bundle;
  }

  async update(id: string, updateBundleDto: UpdateBundleDto): Promise<Bundle> {
    const bundle = await this.findOne(id);

    const courses = updateBundleDto.courseIds
      ? await this.resolveCourses(updateBundleDto.courseIds)
      : bundle.courses;

    const price = updateBundleDto.price ?? bundle.price;
    this.validateBundlePrice(price, courses);

    Object.assign(bundle, updateBundleDto, { courses });
    return this.bundleRepository.save(bundle);
  }

  async remove(id: string): Promise<void> {
    const bundle = await this.findOne(id);
    await this.bundleRepository.remove(bundle);
  }

  private async resolveCourses(courseIds: string[]): Promise<Course[]> {
    if (!courseIds || courseIds.length === 0) {
      return [];
    }
    return this.courseRepository.findBy({ id: courseIds as any });
  }

  private validateBundlePrice(price: number, courses: Course[]): void {
    const totalCoursePrice = courses.reduce(
      (sum, course) => sum + Number(course.price ?? 0),
      0,
    );

    if (Number(price) > totalCoursePrice) {
      throw new BadRequestException(
        `Bundle price (${price}) cannot be greater than the sum of its course prices (${totalCoursePrice})`,
      );
    }
  }
}
