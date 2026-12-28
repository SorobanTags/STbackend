import { BadRequestException, NotFoundException } from '@nestjs/common';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { FileProcessingProcessor, FileProcessingService } from './file-processing.service';

const config = (dir: string) => ({ get: (key: string, fallback?: string) => ({ UPLOAD_DIR: dir, MAX_FILE_SIZE_MB: '1' } as any)[key] ?? fallback });
const cdn = { attachCdnUrls: jest.fn((o: string) => ({ originUrl: o, cdnUrl: `https://cdn.test${o}` })) };
const upload = (over: Partial<Express.Multer.File> = {}) =>
  ({ originalname: 'notes.pdf', mimetype: 'application/pdf', size: 10, buffer: Buffer.from('%PDF-1.7 test'), ...over }) as Express.Multer.File;

describe('File processing queue (#207)', () => {
  let dir: string;
  let prisma: any;
  let queue: any;
  let service: FileProcessingService;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-'));
    prisma = {
      uploadedFile: {
        create: jest.fn().mockResolvedValue({}),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({}),
        findUnique: jest.fn(),
      },
    };
    queue = { add: jest.fn().mockResolvedValue({ id: 'job-1' }) };
    service = new FileProcessingService(queue, prisma, config(dir) as any, cdn as any);
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  describe('submit', () => {
    it('stores the file out of public reach and queues it', async () => {
      const result = await service.submit(upload(), 'user-1', 'resources');

      const row = prisma.uploadedFile.create.mock.calls[0][0].data;
      expect(row.pendingPath).toContain(`${path.sep}.pending${path.sep}`);
      expect(fs.existsSync(row.pendingPath)).toBe(true);
      expect(queue.add).toHaveBeenCalledWith('process-file', { fileId: row.id, userId: 'user-1' }, expect.objectContaining({ attempts: 5 }));
      expect(result).toEqual({ fileId: row.id, jobId: 'job-1', status: 'PENDING' });
    });

    it.each([
      ['an unknown folder', upload(), 'secret'],
      ['a mismatched extension', upload({ originalname: 'evil.exe' }), 'resources'],
      ['an unsupported type', upload({ mimetype: 'application/x-msdownload', originalname: 'a.exe' }), 'resources'],
      ['an oversized file', upload({ size: 2 * 1024 * 1024 }), 'resources'],
    ])('rejects %s', async (_label, file, folder) => {
      await expect(service.submit(file, 'user-1', folder)).rejects.toBeInstanceOf(BadRequestException);
      expect(queue.add).not.toHaveBeenCalled();
    });
  });

  it("hides other users' files", async () => {
    prisma.uploadedFile.findUnique.mockResolvedValue({ id: 'f1', ownerId: 'someone-else' });
    await expect(service.getStatus('f1', 'user-1')).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.getStatus('f1', 'admin', true)).resolves.toEqual(expect.objectContaining({ fileId: 'f1' }));
  });

  describe('processor', () => {
    const job = (fileId: string): any => ({ id: 'j', data: { fileId, userId: 'user-1' }, updateProgress: jest.fn(), opts: { attempts: 5 }, attemptsMade: 0 });
    const pending = (name: string, content: Buffer) => {
      fs.mkdirSync(path.join(dir, '.pending'), { recursive: true });
      const p = path.join(dir, '.pending', name);
      fs.writeFileSync(p, content);
      return p;
    };

    it('scans, checksums, reads dimensions and publishes a clean image', async () => {
      const png = Buffer.alloc(33);
      png.writeUInt32BE(0x89504e47, 0); png.writeUInt32BE(0x0d0a1a0a, 4); png.writeUInt32BE(10, 16); png.writeUInt32BE(20, 20);
      const pendingPath = pending('f1.png', png);
      prisma.uploadedFile.findUnique.mockResolvedValue({ id: 'f1', status: 'PENDING', pendingPath, mimeType: 'image/png', subfolder: 'thumbnails' });
      const scan = { scanFile: jest.fn().mockResolvedValue(undefined) };

      const result = await new FileProcessingProcessor(prisma, scan as any, service).process(job('f1'));

      expect(scan.scanFile).toHaveBeenCalledWith('f1', png);
      expect(result).toEqual(expect.objectContaining({ status: 'READY', originUrl: '/uploads/thumbnails/f1.png' }));
      expect(fs.existsSync(path.join(dir, 'thumbnails', 'f1.png'))).toBe(true);
      expect(fs.existsSync(pendingPath)).toBe(false);
      const data = prisma.uploadedFile.update.mock.calls.at(-1)[0].data;
      expect(data).toEqual(expect.objectContaining({ status: 'READY', width: 10, height: 20, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }));
    });

    it('quarantines and deletes infected files', async () => {
      const pendingPath = pending('f2.pdf', Buffer.from('%PDF evil'));
      prisma.uploadedFile.findUnique.mockResolvedValue({ id: 'f2', status: 'PENDING', pendingPath, mimeType: 'application/pdf', subfolder: 'resources' });
      const scan = { scanFile: jest.fn().mockRejectedValue(new BadRequestException('Malware detected in uploaded file')) };

      const result = await new FileProcessingProcessor(prisma, scan as any, service).process(job('f2'));

      expect(result).toEqual({ status: 'QUARANTINED' });
      expect(fs.existsSync(pendingPath)).toBe(false);
      expect(prisma.uploadedFile.update.mock.calls.at(-1)[0].data.status).toBe('QUARANTINED');
    });

    it('rethrows scanner errors so the job retries, and marks FAILED only on the last attempt', async () => {
      const pendingPath = pending('f3.pdf', Buffer.from('%PDF'));
      prisma.uploadedFile.findUnique.mockResolvedValue({ id: 'f3', status: 'PENDING', pendingPath, mimeType: 'application/pdf', subfolder: 'resources' });
      const scan = { scanFile: jest.fn().mockRejectedValue(new Error('clamd timeout')) };
      const processor = new FileProcessingProcessor(prisma, scan as any, service);

      await expect(processor.process(job('f3'))).rejects.toThrow('clamd timeout');

      await processor.onFailed({ ...job('f3'), attemptsMade: 2 }, new Error('clamd timeout'));
      expect(prisma.uploadedFile.updateMany).not.toHaveBeenCalled();
      await processor.onFailed({ ...job('f3'), attemptsMade: 5 }, new Error('clamd timeout'));
      expect(prisma.uploadedFile.updateMany.mock.calls[0][0].data.status).toBe('FAILED');
    });

    it('skips files that are already finished', async () => {
      prisma.uploadedFile.findUnique.mockResolvedValue({ id: 'f4', status: 'READY' });
      await expect(new FileProcessingProcessor(prisma, {} as any, service).process(job('f4'))).resolves.toEqual({ skipped: true, status: 'READY' });
    });
  });
});
