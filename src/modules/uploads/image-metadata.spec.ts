import { readImageDimensions } from './image-metadata';

const png = (w: number, h: number) => {
  const b = Buffer.alloc(33);
  b.writeUInt32BE(0x89504e47, 0);
  b.writeUInt32BE(0x0d0a1a0a, 4);
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
};

const jpeg = (w: number, h: number) =>
  Buffer.from([
    0xff, 0xd8, // SOI
    0xff, 0xe0, 0x00, 0x10, ...Buffer.alloc(14), // APP0, length 16
    0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 0xff, w >> 8, w & 0xff, 0x03, ...Buffer.alloc(9), // SOF0
  ]);

describe('readImageDimensions (#207)', () => {
  it('reads PNG', () => expect(readImageDimensions(png(640, 480))).toEqual({ width: 640, height: 480 }));
  it('reads JPEG past APP segments', () => expect(readImageDimensions(jpeg(1920, 1080))).toEqual({ width: 1920, height: 1080 }));
  it('reads GIF', () => {
    const b = Buffer.alloc(24);
    b.write('GIF89a', 0, 'ascii');
    b.writeUInt16LE(32, 6);
    b.writeUInt16LE(16, 8);
    expect(readImageDimensions(b)).toEqual({ width: 32, height: 16 });
  });
  it('reads WebP VP8X', () => {
    const b = Buffer.alloc(32);
    b.write('RIFF', 0, 'ascii');
    b.write('WEBP', 8, 'ascii');
    b.write('VP8X', 12, 'ascii');
    b.writeUIntLE(799, 24, 3);
    b.writeUIntLE(599, 27, 3);
    expect(readImageDimensions(b)).toEqual({ width: 800, height: 600 });
  });
  it('returns null for non-images and truncated data', () => {
    expect(readImageDimensions(Buffer.from('%PDF-1.7 hello world, not an image'))).toBeNull();
    expect(readImageDimensions(Buffer.alloc(4))).toBeNull();
  });
});
