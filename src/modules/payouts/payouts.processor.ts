import { Injectable, Logger } from '@nestjs/common';

export interface PayoutTransfer {
  id: string;
  amount: number;
  currency: string;
  destination: string;
  idempotencyKey?: string;
}

export interface PayoutTransferResult {
  success: boolean;
  transferId?: string;
  error?: Error;
  retryable?: boolean;
}

export interface PayoutTransferClient {
  transfer(
    payout: PayoutTransfer,
    idempotencyKey: string,
  ): Promise<PayoutTransferResult>;
}

export interface AdminNotifier {
  notifyPayoutFailure(
    payout: PayoutTransfer,
    error: Error,
    attempts: number,
  ): Promise<void>;
}

export interface PayoutRetryConfig {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

const DEFAULT_RETRY_CONFIG: PayoutRetryConfig = {
  maxAttempts: 5,
  baseDelayMs: 500,
  maxDelayMs: 30_000,
};

@Injectable()
export class PayoutsProcessor {
  private readonly logger = new Logger(PayoutsProcessor.name);

  constructor(
    private readonly transferClient: PayoutTransferClient,
    private readonly adminNotifier: AdminNotifier,
    private readonly retryConfig: PayoutRetryConfig = DEFAULT_RETRY_CONFIG,
  ) {}

  async processPayout(payout: PayoutTransfer): Promise<PayoutTransferResult> {
    const maxAttempts = Math.max(1, this.retryConfig.maxAttempts);
    const idempotencyKey = payout.idempotencyKey ?? `payout:${payout.id}`;
    let lastError: Error | undefined;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const result = await this.transferClient.transfer(
          payout,
          idempotencyKey,
        );

        if (result.success) {
          return result;
        }

        lastError = result.error ?? new Error('Payout transfer failed');

        if (result.retryable === false) {
          break;
        }
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
      }

      if (attempt < maxAttempts) {
        const delayMs = this.calculateBackoff(attempt);
        this.logger.warn(
          `Payout ${payout.id} attempt ${attempt}/${maxAttempts} failed; retrying in ${delayMs}ms`,
        );
        await this.sleep(delayMs);
      }
    }

    const finalError = lastError ?? new Error('Payout transfer failed');
    this.logger.error(
      `Payout ${payout.id} failed after ${maxAttempts} attempt(s): ${finalError.message}`,
    );

    await this.adminNotifier.notifyPayoutFailure(
      payout,
      finalError,
      maxAttempts,
    );

    return {
      success: false,
      error: finalError,
      retryable: false,
    };
  }

  private calculateBackoff(attempt: number): number {
    const exponentialDelay =
      this.retryConfig.baseDelayMs * Math.pow(2, attempt - 1);
    return Math.min(exponentialDelay, this.retryConfig.maxDelayMs);
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
