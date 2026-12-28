export type CertificateOrientation = 'PORTRAIT' | 'LANDSCAPE';

export interface CertificateBranding {
  organizationName?: string;
  primaryColor?: string;
  secondaryColor?: string;
  logoUrl?: string;
  backgroundImageUrl?: string;
  fontFamily?: string;
  footerText?: string;
}

export interface CertificateLayout {
  orientation?: CertificateOrientation;
  titleText?: string;
  subtitleText?: string;
  bodyText?: string;
  showQrCode?: boolean;
  showIssueDate?: boolean;
  showCertificateId?: boolean;
  margin?: number;
}

export interface CertificateSignature {
  name?: string;
  label?: string;
  title?: string;
  imageUrl?: string;
}

export interface CertificateTemplateConfig {
  id: string;
  name: string;
  category: string;
  branding: CertificateBranding;
  layout: CertificateLayout;
  signatures: CertificateSignature[];
  isActive: boolean;
  createdById: string;
  activatedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CertificateRenderData {
  studentName: string;
  courseTitle: string;
  certificateId: string;
  issuedAt: Date;
  category?: string;
}

export interface TemplateValidationResult {
  valid: boolean;
  missing: string[];
}

export const REQUIRED_BRANDING_FIELDS = ['organizationName', 'primaryColor'] as const;
export const REQUIRED_LAYOUT_FIELDS = ['orientation', 'titleText', 'bodyText'] as const;
export const REQUIRED_SIGNATURE_FIELDS = ['name', 'label'] as const;
export const VALID_ORIENTATIONS: CertificateOrientation[] = ['PORTRAIT', 'LANDSCAPE'];
export const HEX_COLOR_PATTERN = /^#([0-9A-Fa-f]{6})$/;

/**
 * Placeholders a template's text may use, filled in when a certificate is
 * rendered. Anything else in `{{ }}` is rejected (#210) instead of silently
 * rendering as an empty string on every issued certificate.
 */
export const CERTIFICATE_PLACEHOLDERS = {
  studentName: "The student's full name",
  courseTitle: 'Title of the completed course',
  certificateId: 'Certificate ID',
  issueDate: 'Date the certificate was issued',
  category: "Course category (the template's category)",
  organizationName: 'branding.organizationName',
} as const;

export type CertificatePlaceholder = keyof typeof CERTIFICATE_PLACEHOLDERS;

/** Template text fields that are interpolated, as `section.field`. */
export const INTERPOLATED_FIELDS = [
  'layout.titleText',
  'layout.subtitleText',
  'layout.bodyText',
  'branding.footerText',
] as const;

export const PLACEHOLDER_PATTERN = /{{\s*(\w+)\s*}}/g;
