import { BadRequestException } from '@nestjs/common';

const ALLOWED_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/jpg',
  'application/pdf',
];

function detectMimeType(buffer: Buffer): string | null {
  if (!buffer || buffer.length < 4) return null;

  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }

  if (
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) {
    return 'image/jpeg';
  }

  if (
    buffer.length >= 4 &&
    buffer[0] === 0x25 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x44 &&
    buffer[3] === 0x46
  ) {
    return 'application/pdf';
  }

  return null;
}

export async function validateFileMimeType(buffer: Buffer, filename: string): Promise<void> {
  const mime = detectMimeType(buffer);

  if (!mime) {
    throw new BadRequestException(
      `Unable to determine file type for ${filename}. Only PNG, JPEG, and PDF files are allowed.`,
    );
  }

  if (!ALLOWED_MIME_TYPES.includes(mime)) {
    throw new BadRequestException(
      `Invalid file type ${mime} for ${filename}. Only PNG, JPEG, and PDF files are allowed.`,
    );
  }
}
