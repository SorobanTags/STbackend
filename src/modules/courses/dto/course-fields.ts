// course-fields.ts — issue #184: shared validation rules for course create/update
import { Transform, TransformFnParams } from 'class-transformer';
import { registerDecorator, ValidationArguments, ValidationOptions } from 'class-validator';

export const COURSE_LEVELS = ['Beginner', 'Intermediate', 'Advanced'] as const;
export type CourseLevel = (typeof COURSE_LEVELS)[number];

export const COURSE_LIMITS = {
  idPattern: /^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/,
  titleMin: 5,
  titleMax: 120,
  descriptionMax: 5000,
  categoryMin: 2,
  categoryMax: 60,
  languageMin: 2,
  languageMax: 40,
  urlMax: 2048,
  priceMax: 100_000,
} as const;

/** Trim strings and collapse runs of whitespace; leaves other types alone. */
export const Trim = () =>
  Transform(({ value }: TransformFnParams) =>
    typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : value,
  );

/** Trim only the ends (keeps paragraph breaks in descriptions). */
export const TrimEnds = () =>
  Transform(({ value }: TransformFnParams) => (typeof value === 'string' ? value.trim() : value));

/** Case-insensitive match onto the canonical level spelling. */
export const NormalizeLevel = () =>
  Transform(({ value }: TransformFnParams) => {
    if (typeof value !== 'string') return value;
    const match = COURSE_LEVELS.find((l) => l.toLowerCase() === value.trim().toLowerCase());
    return match ?? value.trim();
  });

/**
 * An https URL, or a path to a file we host (`/uploads/...`). Rejects
 * `javascript:`, `data:` and plain http so media URLs are safe to render.
 */
export function IsMediaUrl(options?: ValidationOptions) {
  return (object: object, propertyName: string) => {
    registerDecorator({
      name: 'isMediaUrl',
      target: object.constructor,
      propertyName,
      options,
      validator: {
        validate(value: unknown) {
          if (typeof value !== 'string' || value.length > COURSE_LIMITS.urlMax) return false;
          if (/^\/uploads\/[A-Za-z0-9/_.-]+$/.test(value) && !value.includes('..')) return true;
          try {
            const url = new URL(value);
            return url.protocol === 'https:' && Boolean(url.hostname);
          } catch {
            return false;
          }
        },
        defaultMessage(args: ValidationArguments) {
          return `${args.property} must be an https URL or an /uploads/ path`;
        },
      },
    });
  };
}
