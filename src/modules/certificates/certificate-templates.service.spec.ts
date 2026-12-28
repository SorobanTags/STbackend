import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { CertificateTemplatesService } from './certificate-templates.service';
import { PrismaService } from '../../common/prisma/prisma.service';
const NOW = new Date('2026-08-27T00:00:00.000Z');

const COMPLETE_BRANDING = {
  organizationName: 'SorobanLard Academy',
  primaryColor: '#1A365D',
  secondaryColor: '#C9A227',
  footerText: 'Verify at sorobanlard.com',
};

const COMPLETE_LAYOUT = {
  orientation: 'LANDSCAPE' as const,
  titleText: 'Certificate of Completion',
  subtitleText: 'Tailoring',
  bodyText: 'This certifies that {{studentName}} has successfully completed {{courseTitle}}.',
  showIssueDate: true,
  showCertificateId: true,
};

const COMPLETE_SIGNATURES = [
  { name: 'Ada Lovelace', label: 'Director of Education', title: 'PhD' },
  { name: 'Kwame Nkrumah', label: 'Lead Instructor' },
];

function makeRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'tmpl-1',
    name: 'Tailoring Classic',
    category: 'Tailoring',
    branding: COMPLETE_BRANDING,
    layout: COMPLETE_LAYOUT,
    signatures: COMPLETE_SIGNATURES,
    isActive: false,
    createdById: 'admin-1',
    activatedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

describe('CertificateTemplatesService', () => {
  let service: CertificateTemplatesService;

  const mockPrisma: any = {
    certificateTemplate: {
      create: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      count: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      delete: jest.fn(),
    },
    $transaction: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CertificateTemplatesService,
        { provide: PrismaService, useValue: mockPrisma },
      ],
    }).compile();

    service = module.get(CertificateTemplatesService);
    jest.clearAllMocks();
  });

  describe('create / configuration', () => {
    it('creates a draft template with branding, layout, and signatures', async () => {
      const row = makeRow();
      mockPrisma.certificateTemplate.create.mockResolvedValue(row);

      const result = await service.create('admin-1', {
        name: 'Tailoring Classic',
        category: 'Tailoring',
        branding: COMPLETE_BRANDING,
        layout: COMPLETE_LAYOUT,
        signatures: COMPLETE_SIGNATURES,
      });

      expect(result.isActive).toBe(false);
      expect(result.branding.organizationName).toBe('SorobanLard Academy');
      expect(result.layout.orientation).toBe('LANDSCAPE');
      expect(result.signatures).toHaveLength(2);
      expect(mockPrisma.certificateTemplate.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            createdById: 'admin-1',
            isActive: false,
            category: 'Tailoring',
          }),
        }),
      );
    });

    it('allows saving an incomplete draft for later configuration', async () => {
      mockPrisma.certificateTemplate.create.mockResolvedValue(
        makeRow({ branding: {}, layout: {}, signatures: [] }),
      );

      const result = await service.create('admin-1', {
        name: 'WIP',
        category: 'Baking',
      });

      expect(result.isActive).toBe(false);
      expect(result.signatures).toEqual([]);
    });

    it('merges branding and layout on update', async () => {
      mockPrisma.certificateTemplate.findUnique.mockResolvedValue(makeRow());
      mockPrisma.certificateTemplate.update.mockResolvedValue(
        makeRow({ branding: { ...COMPLETE_BRANDING, primaryColor: '#0F172A' } }),
      );

      const result = await service.update('tmpl-1', {
        branding: { primaryColor: '#0F172A' },
      });

      expect(result.branding.primaryColor).toBe('#0F172A');
      expect(mockPrisma.certificateTemplate.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            branding: expect.objectContaining({
              organizationName: 'SorobanLard Academy',
              primaryColor: '#0F172A',
            }),
          }),
        }),
      );
    });
  });

  describe('validation', () => {
    it('reports all missing required fields', () => {
      const result = service.validateRequiredFields({
        branding: {},
        layout: {},
        signatures: [],
      });

      expect(result.valid).toBe(false);
      expect(result.missing).toEqual(expect.arrayContaining([
        'branding.organizationName',
        'branding.primaryColor',
        'layout.orientation',
        'layout.titleText',
        'layout.bodyText',
        'signatures',
      ]));
    });

    it('treats a complete template as valid', () => {
      const result = service.validateRequiredFields({
        branding: COMPLETE_BRANDING,
        layout: COMPLETE_LAYOUT,
        signatures: COMPLETE_SIGNATURES,
      });

      expect(result.valid).toBe(true);
      expect(result.missing).toEqual([]);
    });

    it('flags incomplete signature entries', () => {
      const result = service.validateRequiredFields({
        branding: COMPLETE_BRANDING,
        layout: COMPLETE_LAYOUT,
        signatures: [{ name: 'Ada' }],
      });

      expect(result.valid).toBe(false);
      expect(result.missing).toContain('signatures[0].label');
    });
  });

  describe('activation', () => {
    it('activates a complete template and deactivates the previous one for the category', async () => {
      const draft = makeRow();
      const activated = makeRow({ isActive: true, activatedAt: NOW });
      mockPrisma.certificateTemplate.findUnique.mockResolvedValue(draft);
      mockPrisma.$transaction.mockImplementation(async (fn: (tx: any) => Promise<unknown>) => {
        return fn({
          certificateTemplate: {
            updateMany: mockPrisma.certificateTemplate.updateMany.mockResolvedValue({ count: 1 }),
            update: mockPrisma.certificateTemplate.update.mockResolvedValue(activated),
          },
        });
      });

      const result = await service.activate('tmpl-1');

      expect(result.isActive).toBe(true);
      expect(mockPrisma.certificateTemplate.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            isActive: true,
            id: { not: 'tmpl-1' },
          }),
          data: { isActive: false },
        }),
      );
    });

    it('rejects activation when required fields are missing', async () => {
      mockPrisma.certificateTemplate.findUnique.mockResolvedValue(
        makeRow({ branding: {}, layout: {}, signatures: [] }),
      );

      await expect(service.activate('tmpl-1')).rejects.toBeInstanceOf(BadRequestException);
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when activating a missing template', async () => {
      mockPrisma.certificateTemplate.findUnique.mockResolvedValue(null);
      await expect(service.activate('missing')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('blocks incomplete updates to an already-active template', async () => {
      mockPrisma.certificateTemplate.findUnique.mockResolvedValue(
        makeRow({ isActive: true }),
      );

      await expect(
        service.update('tmpl-1', { branding: { organizationName: '' } }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('refuses to delete the active template', async () => {
      mockPrisma.certificateTemplate.findUnique.mockResolvedValue(
        makeRow({ isActive: true }),
      );

      await expect(service.remove('tmpl-1')).rejects.toBeInstanceOf(ForbiddenException);
      expect(mockPrisma.certificateTemplate.delete).not.toHaveBeenCalled();
    });
  });

  describe('preview', () => {
    it('renders a PDF preview for a draft template before activation', async () => {
      mockPrisma.certificateTemplate.findUnique.mockResolvedValue(
        makeRow({ isActive: false, branding: { organizationName: 'Preview Org' } }),
      );

      const buffer = await service.preview('tmpl-1', { studentName: 'Amina Bello' });

      expect(Buffer.isBuffer(buffer)).toBe(true);
      expect(buffer.subarray(0, 4).toString()).toBe('%PDF');
      expect(buffer.length).toBeGreaterThan(100);
    });

    it('throws NotFoundException when previewing a missing template', async () => {
      mockPrisma.certificateTemplate.findUnique.mockResolvedValue(null);
      await expect(service.preview('missing')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('getActiveTemplateForCategory', () => {
    it('returns the active template for a category', async () => {
      mockPrisma.certificateTemplate.findFirst.mockResolvedValue(
        makeRow({ isActive: true, activatedAt: NOW }),
      );

      const result = await service.getActiveTemplateForCategory('Tailoring');
      expect(result.isActive).toBe(true);
      expect(result.category).toBe('Tailoring');
    });

    it('throws when no active template exists for the category', async () => {
      mockPrisma.certificateTemplate.findFirst.mockResolvedValue(null);
      await expect(service.getActiveTemplateForCategory('Makeup'))
        .rejects.toBeInstanceOf(NotFoundException);
    });
  });

  // ----------------------------------------------------------
  // Issue #210 — template management
  // ----------------------------------------------------------
  describe('placeholders (#210)', () => {
    it('lists every placeholder with its token', () => {
      const { placeholders, fields } = service.listPlaceholders();
      expect(placeholders.map((p) => p.token)).toEqual(
        expect.arrayContaining(['{{studentName}}', '{{courseTitle}}', '{{issueDate}}']),
      );
      expect(fields).toContain('layout.bodyText');
    });

    it('finds unknown placeholders in every interpolated field', () => {
      expect(
        service.findUnknownPlaceholders({
          layout: { titleText: 'Hi {{ studentNam }}', bodyText: '{{courseTitle}} on {{date}}' },
          branding: { footerText: '{{organizationName}} {{url}}' },
        }),
      ).toEqual([
        'layout.titleText: {{ studentNam }}',
        'layout.bodyText: {{date}}',
        'branding.footerText: {{url}}',
      ]);
    });

    it('rejects a create with a typo in a placeholder', async () => {
      await expect(
        service.create('admin-1', {
          name: 'Bad',
          category: 'Tailoring',
          layout: { ...COMPLETE_LAYOUT, bodyText: 'Awarded to {{studentNam}}' },
        } as any),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(mockPrisma.certificateTemplate.create).not.toHaveBeenCalled();
    });

    it('rejects an update that introduces an unknown placeholder', async () => {
      mockPrisma.certificateTemplate.findUnique.mockResolvedValue(makeRow());
      await expect(
        service.update('tmpl-1', { branding: { footerText: 'See {{verifyUrl}}' } } as any),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(mockPrisma.certificateTemplate.update).not.toHaveBeenCalled();
    });

    it('refuses to activate a stored template with an unknown placeholder', async () => {
      mockPrisma.certificateTemplate.findUnique.mockResolvedValue(
        makeRow({ layout: { ...COMPLETE_LAYOUT, bodyText: '{{learner}} completed {{courseTitle}}' } }),
      );
      await expect(service.activate('tmpl-1')).rejects.toBeInstanceOf(BadRequestException);
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });
  });

  describe('duplicate (#210)', () => {
    it('copies an active template into an inactive draft', async () => {
      mockPrisma.certificateTemplate.findUnique.mockResolvedValue(makeRow({ isActive: true }));
      mockPrisma.certificateTemplate.create.mockImplementation(({ data }: any) =>
        Promise.resolve(makeRow({ ...data, id: 'tmpl-2', activatedAt: null })),
      );

      const copy = await service.duplicate('tmpl-1', 'admin-2');

      expect(mockPrisma.certificateTemplate.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          name: 'Tailoring Classic (copy)',
          category: 'Tailoring',
          isActive: false,
          createdById: 'admin-2',
          layout: COMPLETE_LAYOUT,
        }),
      });
      expect(copy.isActive).toBe(false);
      expect(copy.id).toBe('tmpl-2');
    });

    it('takes a new name and category', async () => {
      mockPrisma.certificateTemplate.findUnique.mockResolvedValue(makeRow());
      mockPrisma.certificateTemplate.create.mockImplementation(({ data }: any) =>
        Promise.resolve(makeRow({ ...data, id: 'tmpl-3' })),
      );

      await service.duplicate('tmpl-1', 'admin-1', { name: 'Makeup v1', category: 'Makeup' });

      expect(mockPrisma.certificateTemplate.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ name: 'Makeup v1', category: 'Makeup' }),
      });
    });

    it('404s for a missing template', async () => {
      mockPrisma.certificateTemplate.findUnique.mockResolvedValue(null);
      await expect(service.duplicate('nope', 'admin-1')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('previewDraft (#210)', () => {
    it('renders an unsaved configuration without writing anything', async () => {
      const pdf = await service.previewDraft({
        category: 'Tailoring',
        branding: COMPLETE_BRANDING,
        layout: { ...COMPLETE_LAYOUT, titleText: 'Award for {{studentName}}' },
        signatures: COMPLETE_SIGNATURES,
        studentName: 'Test Student',
      } as any);

      expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
      expect(mockPrisma.certificateTemplate.create).not.toHaveBeenCalled();
      expect(mockPrisma.certificateTemplate.update).not.toHaveBeenCalled();
    });

    it('rejects unknown placeholders in a draft', async () => {
      await expect(
        service.previewDraft({ layout: { bodyText: '{{nope}}' } } as any),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});

