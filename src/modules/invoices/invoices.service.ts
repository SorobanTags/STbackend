// invoices.service.ts
import { Injectable, NotFoundException, BadRequestException, ForbiddenException, Logger } from '@nestjs/common';
import PDFDocument from 'pdfkit';
import { PrismaService } from '../../common/prisma/prisma.service';
import { StellarService } from '../../common/stellar/stellar.service';
import { StellarIntegrationError } from '../../common/stellar/stellar-errors';
import { NotificationsService } from '../notifications/notifications.service';

@Injectable()
export class InvoicesService {
  private readonly logger = new Logger(InvoicesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly stellar: StellarService,
    private readonly notifications: NotificationsService,
  ) {}

  /**
   * Generates an invoice for a confirmed enrollment payment, renders it as a
   * PDF, and emails it to the student. Called once an enrollment's on-chain
   * transaction has been confirmed.
   */
  async generateForEnrollment(enrollmentId: string) {
    const existing = await this.prisma.invoice.findUnique({ where: { enrollmentId } });
    // Only a fully delivered invoice short-circuits; an unsent one is retried below.
    if (existing?.emailSent) return existing;

    const enrollment = await this.prisma.enrollment.findUnique({
      where: { id: enrollmentId },
      include: { course: true, student: true },
    });
    if (!enrollment) throw new NotFoundException('Enrollment not found');

    await this.validatePayment(enrollment.txHash, Number(enrollment.amountPaid));

    // Reuse the row from a previous failed attempt; the PDF needs its invoiceNumber, so create comes before render.
    const invoice =
      existing ??
      (await this.prisma.invoice.create({
        data: {
          enrollmentId: enrollment.id,
          studentId: enrollment.studentId,
          courseId: enrollment.courseId,
          amount: enrollment.amountPaid,
          txHash: enrollment.txHash,
        },
      }));

    let pdfBuffer: Buffer;
    try {
      pdfBuffer = await this.renderInvoicePdf({
        invoiceNumber: invoice.invoiceNumber,
        studentName: enrollment.student.name ?? enrollment.student.stellarAddress,
        courseTitle: enrollment.course.title,
        amount: Number(enrollment.amountPaid),
        txHash: enrollment.txHash,
        issuedAt: invoice.issuedAt,
      });
    } catch (error) {
      // Roll back the new row so a retry starts clean. Existing rows are kept for retry.
      if (!existing) await this.prisma.invoice.delete({ where: { id: invoice.id } });
      throw error;
    }

    if (enrollment.student.email) {
      const sent = await this.notifications.sendInvoiceEmail(
        enrollment.student.email,
        invoice.invoiceNumber,
        enrollment.course.title,
        pdfBuffer,
      );
      if (sent) {
        await this.prisma.invoice.update({
          where: { id: invoice.id },
          data: { emailSent: true },
        });
      }
    }

    this.logger.log(`Invoice #${invoice.invoiceNumber} generated for enrollment ${enrollmentId}`);
    return invoice;
  }

  async findOne(id: string, requesterId: string, isAdmin: boolean) {
    const invoice = await this.prisma.invoice.findUnique({ where: { id } });
    if (!invoice) throw new NotFoundException('Invoice not found');
    this.assertCanView(invoice.studentId, requesterId, isAdmin);
    return invoice;
  }

  async findByEnrollment(enrollmentId: string, requesterId: string, isAdmin: boolean) {
    const invoice = await this.prisma.invoice.findUnique({ where: { enrollmentId } });
    if (!invoice) throw new NotFoundException('Invoice not found for this enrollment');
    this.assertCanView(invoice.studentId, requesterId, isAdmin);
    return invoice;
  }

  private assertCanView(studentId: string, requesterId: string, isAdmin: boolean) {
    if (!isAdmin && studentId !== requesterId) {
      throw new ForbiddenException('You can only view your own invoices');
    }
  }

  /**
   * Confirms the on-chain transaction backing the payment actually succeeded
   * before an invoice is issued for it.
   */
  private async validatePayment(txHash: string | null, amountPaid: number) {
    if (amountPaid <= 0) {
      throw new BadRequestException('Cannot invoice a payment with a non-positive amount');
    }
    if (!txHash) return;

    let txStatus: { status: string; successful: boolean };
    try {
      txStatus = await this.stellar.getTransactionStatus(txHash);
    } catch (error) {
      // RPC down → 503 (retry later), not "transaction not found" (#247)
      if (error instanceof StellarIntegrationError) throw error.toHttpException();
      throw error;
    }
    if (txStatus.status === 'NOT_FOUND') {
      throw new BadRequestException('Cannot invoice a payment whose on-chain transaction could not be found');
    }
    if (!txStatus.successful) {
      throw new BadRequestException('Cannot invoice a payment whose on-chain transaction did not succeed');
    }
  }

  private renderInvoicePdf(data: {
    invoiceNumber: number;
    studentName: string;
    courseTitle: string;
    amount: number;
    txHash: string | null;
    issuedAt: Date;
  }): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const doc = new PDFDocument({ margin: 50 });
      const chunks: Buffer[] = [];
      doc.on('data', (chunk) => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      doc.fontSize(20).text('SorobanLard', { continued: false });
      doc.fontSize(10).fillColor('#666').text('Africa\'s practical skills learning platform');
      doc.moveDown(2);

      doc.fillColor('#000').fontSize(16).text(`Invoice #${data.invoiceNumber}`);
      doc.fontSize(10).fillColor('#666').text(`Issued: ${data.issuedAt.toDateString()}`);
      doc.moveDown(1.5);

      doc.fillColor('#000').fontSize(12).text(`Billed to: ${data.studentName}`);
      doc.moveDown(1);

      doc.fontSize(12).text(`Course: ${data.courseTitle}`);
      doc.text(`Amount paid: ${data.amount.toFixed(2)} USDC`);
      if (data.txHash) doc.text(`Transaction hash: ${data.txHash}`);
      doc.moveDown(2);

      doc.fontSize(9).fillColor('#999').text('Thank you for learning with SorobanLard.');
      doc.end();
    });
  }
}
