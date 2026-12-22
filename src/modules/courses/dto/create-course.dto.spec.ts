import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateCourseDto } from './create-course.dto';
import { UpdateCourseDto } from './update-course.dto';
import { GLOBAL_VALIDATION_OPTIONS } from '../../../common/pipes/global-validation.pipe';

const valid = {
  courseId: 'COURSE-TAILORING-001',
  title: 'Professional Tailoring',
  category: 'Tailoring',
  price: 50,
};

const errorsFor = async (cls: any, body: Record<string, unknown>) => {
  const dto = plainToInstance(cls, body, GLOBAL_VALIDATION_OPTIONS.transformOptions);
  const errors = await validate(dto as object, { whitelist: true });
  return { dto: dto as any, props: errors.map((e) => e.property) };
};

describe('CreateCourseDto (#184)', () => {
  it('accepts a minimal valid course', async () => {
    expect((await errorsFor(CreateCourseDto, valid)).props).toEqual([]);
  });

  it.each([
    ['courseId', 'has spaces'],
    ['courseId', '-starts-with-dash'],
    ['courseId', 'ab'],
    ['title', 'abc'],
    ['title', 'x'.repeat(121)],
    ['category', ' '],
    ['level', 'Expert'],
    ['language', 'x'],
    ['thumbnailUrl', 'javascript:alert(1)'],
    ['thumbnailUrl', 'http://insecure.example.com/a.png'],
    ['previewVideoUrl', '/uploads/../etc/passwd'],
    ['price', -1],
    ['price', 1_000_000],
    ['price', 0.123456789],
    ['price', 'free'],
    ['platformFeePercent', 101],
  ])('rejects %s = %p', async (field, value) => {
    expect((await errorsFor(CreateCourseDto, { ...valid, [field]: value })).props).toContain(field);
  });

  it('trims text and normalises the level', async () => {
    const { dto, props } = await errorsFor(CreateCourseDto, {
      ...valid,
      title: '  Professional    Tailoring  ',
      level: 'advanced',
      thumbnailUrl: '/uploads/thumbnails/a.png',
      previewVideoUrl: 'https://cdn.example.com/v.mp4',
      price: 0,
    });
    expect(props).toEqual([]);
    expect(dto.title).toBe('Professional Tailoring');
    expect(dto.level).toBe('Advanced');
  });

  it('converts a numeric string price, as query/form clients send', async () => {
    const { dto, props } = await errorsFor(CreateCourseDto, { ...valid, price: '12.5' });
    expect(props).toEqual([]);
    expect(dto.price).toBe(12.5);
  });
});

describe('UpdateCourseDto (#184)', () => {
  it('has no status, fee or ownership fields to mass-assign', async () => {
    const dto = plainToInstance(UpdateCourseDto, { title: 'Valid title', status: 'ACTIVE', platformFeePercent: 0 });
    const errors = await validate(dto, { whitelist: true, forbidNonWhitelisted: true });
    expect(errors.map((e) => e.property).sort()).toEqual(['platformFeePercent', 'status']);
  });

  it('applies the create rules to each field', async () => {
    expect((await errorsFor(UpdateCourseDto, { price: -5, level: 'Pro' })).props.sort()).toEqual(['level', 'price']);
  });
});
