// stellar-errors.ts — issue #247: typed errors for the Soroban RPC / contract integration.
//
// Every failure leaving StellarService is a StellarIntegrationError with a
// code saying what went wrong and whether retrying can help. The original RPC
// message is kept as the error message (callers such as the event poller parse
// it, e.g. "startLedger must be within the ledger range: …").
import { HttpException, HttpStatus } from '@nestjs/common';
import { errorMessage, errorStatus, isTransientError } from '../resilience/retry';

export enum StellarErrorCode {
  /** RPC unreachable, 5xx, or network failure. */
  RPC_UNAVAILABLE = 'RPC_UNAVAILABLE',
  RPC_TIMEOUT = 'RPC_TIMEOUT',
  RATE_LIMITED = 'RATE_LIMITED',
  /** Requested ledger is outside the RPC's retention window. */
  LEDGER_OUT_OF_RANGE = 'LEDGER_OUT_OF_RANGE',
  /** The contract call ran and the contract returned an error. */
  CONTRACT_ERROR = 'CONTRACT_ERROR',
  /** Simulation failed for a reason other than a contract error. */
  SIMULATION_FAILED = 'SIMULATION_FAILED',
  /** Bad address, hash or argument; retrying won't help. */
  INVALID_REQUEST = 'INVALID_REQUEST',
  NOT_CONFIGURED = 'NOT_CONFIGURED',
  UNKNOWN = 'UNKNOWN',
}

// UNKNOWN stays retryable: an unrecognised RPC failure is more often transport
// than logic, and retrying it was the previous behaviour for every error.
const RETRYABLE = new Set([
  StellarErrorCode.RPC_UNAVAILABLE,
  StellarErrorCode.RPC_TIMEOUT,
  StellarErrorCode.RATE_LIMITED,
  StellarErrorCode.UNKNOWN,
]);

export class StellarIntegrationError extends Error {
  readonly retryable: boolean;

  constructor(
    readonly code: StellarErrorCode,
    message: string,
    readonly operation: string,
    readonly details: { contractErrorCode?: number; rpcStatus?: number; attempts?: number } = {},
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'StellarIntegrationError';
    this.retryable = RETRYABLE.has(code);
  }

  /** HTTP status a controller should answer with if this reaches the client. */
  get httpStatus(): HttpStatus {
    switch (this.code) {
      case StellarErrorCode.RATE_LIMITED:
      case StellarErrorCode.RPC_UNAVAILABLE:
      case StellarErrorCode.RPC_TIMEOUT:
      case StellarErrorCode.NOT_CONFIGURED:
        return HttpStatus.SERVICE_UNAVAILABLE;
      case StellarErrorCode.INVALID_REQUEST:
        return HttpStatus.BAD_REQUEST;
      case StellarErrorCode.CONTRACT_ERROR:
        return HttpStatus.UNPROCESSABLE_ENTITY;
      default:
        return HttpStatus.BAD_GATEWAY;
    }
  }

  /** For controllers/services: an HttpException with a client-safe body. */
  toHttpException(publicMessage?: string): HttpException {
    return new HttpException(
      {
        statusCode: this.httpStatus,
        message: publicMessage ?? this.publicMessage(),
        code: this.code,
        retryable: this.retryable,
        ...(this.details.contractErrorCode !== undefined ? { contractErrorCode: this.details.contractErrorCode } : {}),
      },
      this.httpStatus,
    );
  }

  private publicMessage(): string {
    if (this.retryable) return 'The Stellar network could not be reached; please try again shortly';
    if (this.code === StellarErrorCode.CONTRACT_ERROR) return 'The SorobanLard contract rejected the request';
    if (this.code === StellarErrorCode.INVALID_REQUEST) return this.message;
    return 'The Stellar network returned an unexpected error';
  }

  toJSON() {
    return { name: this.name, code: this.code, message: this.message, operation: this.operation, retryable: this.retryable, ...this.details };
  }
}

/** "HostError: Error(Contract, #3)" → 3 */
export function parseContractErrorCode(message: string): number | undefined {
  const match = /Error\(Contract,\s*#(\d+)\)/i.exec(message);
  return match ? Number(match[1]) : undefined;
}

/** Maps anything thrown by the SDK / RPC to a StellarIntegrationError. */
export function classifyStellarError(error: unknown, operation: string, attempts?: number): StellarIntegrationError {
  if (error instanceof StellarIntegrationError) return error;
  const message = errorMessage(error);
  const rpcStatus = errorStatus(error);
  const details = { rpcStatus, attempts };

  let code: StellarErrorCode;
  const contractErrorCode = parseContractErrorCode(message);
  if (contractErrorCode !== undefined) {
    return new StellarIntegrationError(StellarErrorCode.CONTRACT_ERROR, message, operation, { ...details, contractErrorCode }, error);
  } else if (/ledger range/i.test(message)) {
    code = StellarErrorCode.LEDGER_OUT_OF_RANGE;
  } else if (rpcStatus === 429 || /too many requests|rate limit/i.test(message)) {
    code = StellarErrorCode.RATE_LIMITED;
  } else if (/timeout|timed out|ETIMEDOUT/i.test(message) || (error as any)?.code === 'ECONNABORTED') {
    code = StellarErrorCode.RPC_TIMEOUT;
  } else if (/^Simulation error/i.test(message)) {
    code = StellarErrorCode.SIMULATION_FAILED;
  } else if (isTransientError(error)) {
    code = StellarErrorCode.RPC_UNAVAILABLE;
  } else if ((rpcStatus !== undefined && rpcStatus >= 400 && rpcStatus < 500) || /invalid|malformed|bad request|checksum|unsupported address/i.test(message)) {
    code = StellarErrorCode.INVALID_REQUEST;
  } else {
    code = StellarErrorCode.UNKNOWN;
  }
  return new StellarIntegrationError(code, message, operation, details, error);
}

/** Only transient RPC failures are retried; contract/argument errors fail at once. */
export function isRetryableStellarError(error: unknown): boolean {
  return classifyStellarError(error, 'retry-check').retryable;
}
