import { Injectable, NotFoundException, BadRequestException, ForbiddenException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Exam } from './entities/exam.entity';
import { ExamAttempt } from './entities/exam-attempt.entity';
import { CreateExamDto } from './dto/create-exam.dto';
import { UpdateExamDto } from './dto/update-exam.dto';
import { SubmitExamDto } from './dto/submit-exam.dto';

const DEFAULT_GRACE_PERIOD_SECONDS = 30;

export interface StartAttemptResult extends ExamAttempt {
  remainingAttempts: number | null;
}

@Injectable()
export class ExamsService {
  constructor(
    @InjectRepository(Exam)
    private readonly examRepository: Repository<Exam>,
    @InjectRepository(ExamAttempt)
    private readonly attemptRepository: Repository<ExamAttempt>,
  ) {}

  async create(createExamDto: CreateExamDto): Promise<Exam> {
    this.validateMaxAttempts(createExamDto.maxAttempts);
    const exam = this.examRepository.create(createExamDto);
    return this.examRepository.save(exam);
  }

  async findAll(): Promise<Exam[]> {
    return this.examRepository.find();
  }

  async findOne(id: string): Promise<Exam> {
    const exam = await this.examRepository.findOne({ where: { id } });
    if (!exam) {
      throw new NotFoundException(`Exam ${id} not found`);
    }
    return exam;
  }

  async update(id: string, updateExamDto: UpdateExamDto): Promise<Exam> {
    this.validateMaxAttempts(updateExamDto.maxAttempts);
    const exam = await this.findOne(id);
    Object.assign(exam, updateExamDto);
    return this.examRepository.save(exam);
  }

  async remove(id: string): Promise<void> {
    const exam = await this.findOne(id);
    await this.examRepository.remove(exam);
  }

  async startAttempt(examId: string, userId: string): Promise<StartAttemptResult> {
    const exam = await this.findOne(examId);
    const maxAttempts = exam.maxAttempts ?? null;
    let remainingAttempts: number | null = null;

    if (maxAttempts != null) {
      const usedAttempts = await this.attemptRepository.count({
        where: { exam: { id: examId }, userId },
      });
      if (usedAttempts >= maxAttempts) {
        throw new BadRequestException(
          `Maximum number of attempts (${maxAttempts}) reached for this exam`,
        );
      }
      remainingAttempts = maxAttempts - usedAttempts - 1;
    }

    const attempt = this.attemptRepository.create({
      exam,
      userId,
      startedAt: new Date(),
    });
    const saved = await this.attemptRepository.save(attempt);
    return Object.assign(saved, { remainingAttempts });
  }

  async submitAttempt(
    attemptId: string,
    userId: string,
    submitExamDto: SubmitExamDto,
  ): Promise<ExamAttempt> {
    const attempt = await this.attemptRepository.findOne({
      where: { id: attemptId },
      relations: ['exam'],
    });
    if (!attempt) {
      throw new NotFoundException(`Exam attempt ${attemptId} not found`);
    }
    if (attempt.userId !== userId) {
      throw new ForbiddenException('You cannot submit another user\'s attempt');
    }
    if (attempt.submittedAt) {
      throw new BadRequestException('Exam attempt has already been submitted');
    }

    const exam = attempt.exam;
    if (exam?.timeLimitMinutes != null) {
      const graceSeconds = this.getGracePeriodSeconds();
      const deadline =
        new Date(attempt.startedAt).getTime() +
        exam.timeLimitMinutes * 60 * 1000 +
        graceSeconds * 1000;
      if (Date.now() > deadline) {
        throw new BadRequestException(
          'Submission rejected: time limit for this exam attempt has elapsed',
        );
      }
    }

    attempt.answers = submitExamDto.answers;
    attempt.submittedAt = new Date();
    return this.attemptRepository.save(attempt);
  }

  private validateMaxAttempts(maxAttempts?: number | null): void {
    if (maxAttempts == null) {
      return;
    }
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
      throw new BadRequestException('maxAttempts must be a positive integer');
    }
  }

  private getGracePeriodSeconds(): number {
    const raw = process.env.EXAM_SUBMISSION_GRACE_PERIOD_SECONDS;
    if (raw === undefined || raw === '') {
      return DEFAULT_GRACE_PERIOD_SECONDS;
    }
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed >= 0
      ? parsed
      : DEFAULT_GRACE_PERIOD_SECONDS;
  }
}
