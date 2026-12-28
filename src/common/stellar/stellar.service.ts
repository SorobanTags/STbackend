import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  Networks,
  SorobanRpc,
  Contract,
  TransactionBuilder,
  BASE_FEE,
  Keypair,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import { retry } from '../resilience/retry';
import {
  StellarErrorCode,
  StellarIntegrationError,
  classifyStellarError,
  isRetryableStellarError,
} from './stellar-errors';

/**
 * StellarService
 *
 * Provides:
 *  - Soroban RPC client for querying the Stellar network
 *  - Contract event fetching (EventsService poller)
 *  - Read-only contract simulation (is_enrolled, verify_certificate, etc.)
 *  - USDC / stroops conversion helpers
 *
 * This service does NOT submit write transactions — all writes are signed
 * by the user's Freighter wallet in the frontend. The admin wallet address
 * (for course approval, mark_completed, issue_certificate) is managed
 * by a separate secure signing service in production.
 */
/** Events requested per getEvents call. */
export const EVENT_PAGE_LIMIT = 100;

/**
 * Reads the ledger range out of an RPC error such as
 * "startLedger must be within the ledger range: 51200 - 172000".
 * Returns null when the error is about something else.
 */
export function parseLedgerRangeError(error: unknown): { oldest: number; latest: number } | null {
  const message = error instanceof Error ? error.message : String(error ?? '');
  const match = /ledger range:?\s*(\d+)\s*-\s*(\d+)/i.exec(message);
  if (!match) return null;
  return { oldest: Number(match[1]), latest: Number(match[2]) };
}

@Injectable()
export class StellarService implements OnModuleInit {
  private readonly logger = new Logger(StellarService.name);

  private rpcClient: SorobanRpc.Server;
  private networkPassphrase: string;
  private contractId: string;

  /** Number of attempts for RPC calls before giving up (retry-with-backoff). */
  private readonly maxAttempts = 3;
  /** Base delay (ms) for exponential backoff between retries. */
  private readonly baseRetryDelayMs = 500;

  constructor(private readonly config: ConfigService) {}

  async onModuleInit() {
    const rpcUrl      = this.config.get<string>('STELLAR_RPC_URL');
    const networkName = this.config.get<string>('STELLAR_NETWORK', 'testnet');
    const contractId  = this.config.get<string>('SOROBANLARD_CONTRACT_ID');

    if (!rpcUrl || rpcUrl.trim() === '') {
      throw new Error('STELLAR_RPC_URL is required but was not configured');
    }
    if (!contractId || contractId.trim() === '') {
      throw new Error(
        'SOROBANLARD_CONTRACT_ID is required but was not configured',
      );
    }

    const normalisedNetwork = (networkName ?? '').trim().toLowerCase();
    if (normalisedNetwork !== 'mainnet' && normalisedNetwork !== 'testnet') {
      throw new Error(
        `Invalid STELLAR_NETWORK "${networkName}": expected "mainnet" or "testnet"`,
      );
    }

    this.rpcClient = new SorobanRpc.Server(rpcUrl, { allowHttp: true });
    this.contractId = contractId;
    this.networkPassphrase =
      normalisedNetwork === 'mainnet' ? Networks.PUBLIC : Networks.TESTNET;

    this.logger.log(`Stellar connected to ${normalisedNetwork} (${rpcUrl})`);
    this.logger.log(`SorobanLard contract: ${this.contractId}`);
  }

  // ----------------------------------------------------------
  // RPC ACCESS
  // ----------------------------------------------------------

  getClient(): SorobanRpc.Server      { return this.rpcClient; }
  getNetworkPassphrase(): string       { return this.networkPassphrase; }
  getContractId(): string              { return this.contractId; }

  /**
   * Execute an RPC operation with retry-with-backoff (#247, #248).
   *
   * Transient failures (network, timeouts, 429/5xx, unrecognised RPC errors)
   * are retried up to `maxAttempts` times with exponential backoff; contract
   * errors, invalid requests and out-of-range ledgers fail at once. Whatever
   * is finally thrown is a StellarIntegrationError carrying a code, whether it
   * is retryable, and the original RPC message.
   */
  private async withRetry<T>(label: string, fn: () => Promise<T>): Promise<T> {
    let attempts = 0;
    try {
      return await retry(
        () => {
          attempts++;
          return fn();
        },
        {
          label,
          attempts: this.maxAttempts,
          baseDelayMs: this.baseRetryDelayMs,
          maxDelayMs: this.baseRetryDelayMs * 2 ** (this.maxAttempts - 1),
          jitter: false,
          retryOn: isRetryableStellarError,
          logger: this.logger,
        },
      );
    } catch (error) {
      const failure = classifyStellarError(error, label, attempts);
      this.logger.error(
        `${label} failed after ${attempts} attempt(s) [${failure.code}]: ${failure.message}`,
      );
      throw failure;
    }
  }

  async getLatestLedger(): Promise<number> {
    const info = await this.withRetry('getLatestLedger', () =>
      this.rpcClient.getLatestLedger(),
    );
    return info.sequence;
  }

  // ----------------------------------------------------------
  // EVENT FETCHING
  // ----------------------------------------------------------

  /**
   * Fetch one page (up to EVENT_PAGE_LIMIT) of SorobanLard contract events.
   * Called every 5 seconds by EventsService.
   *
   * With a `cursor` (an event's paging token) the page starts right after that
   * event, so a ledger whose events span two pages is never cut short. Without
   * one it starts at `startLedger`. The RPC refuses both together.
   */
  async fetchContractEvents(
    startLedger: number,
    cursor?: string | null,
  ): Promise<SorobanRpc.Api.EventResponse[]> {
    const filters = [{ type: 'contract' as const, contractIds: [this.contractId] }];
    const request = cursor
      ? { cursor, filters, limit: EVENT_PAGE_LIMIT }
      : { startLedger, filters, limit: EVENT_PAGE_LIMIT };
    const result = await this.withRetry('fetchContractEvents', () =>
      this.rpcClient.getEvents(request as SorobanRpc.Server.GetEventsRequest),
    );
    return result.events ?? [];
  }

  // ----------------------------------------------------------
  // READ-ONLY CONTRACT CALLS
  // ----------------------------------------------------------

  /**
   * Simulate a read-only contract call — no gas, no signing.
   * Used to check on-chain state (is_enrolled, verify_certificate).
   *
   * Retries with backoff on RPC timeouts/downtime; rethrows on exhausted
   * retries so callers can react (e.g. mark certificate issuance FAILED).
   */
  async simulateCall(method: string, args: xdr.ScVal[]): Promise<any> {
    try {
      const contract    = new Contract(this.contractId);
      const dummyKeypair = Keypair.random();
      const dummyAccount = {
        accountId: () => dummyKeypair.publicKey(),
        sequenceNumber: () => '0',
        incrementSequenceNumber: () => {},
      } as any;

      const tx = new TransactionBuilder(dummyAccount, {
        fee: BASE_FEE,
        networkPassphrase: this.networkPassphrase,
      })
        .addOperation(contract.call(method, ...args))
        .setTimeout(30)
        .build();

      const simulation = await this.withRetry(`simulateCall(${method})`, () =>
        this.rpcClient.simulateTransaction(tx),
      );
      if (SorobanRpc.Api.isSimulationError(simulation)) {
        // "Error(Contract, #N)" becomes CONTRACT_ERROR with contractErrorCode N
        throw classifyStellarError(new Error(`Simulation error: ${simulation.error}`), `simulateCall(${method})`);
      }
      if (SorobanRpc.Api.isSimulationSuccess(simulation) && simulation.result) {
        return scValToNative(simulation.result.retval);
      }
      return null;
    } catch (error) {
      const failure = classifyStellarError(error, `simulateCall(${method})`);
      this.logger.error(`simulateCall(${method}) failed [${failure.code}]: ${failure.message}`);
      throw failure;
    }
  }

  /**
   * Turns a read-only check into a definite yes/no, or throws when the chain
   * couldn't be asked (#247). Previously every failure became `false`, so an
   * RPC outage reported valid certificates as missing.
   *
   *  - the contract answered → its answer;
   *  - the contract rejected the call (CONTRACT_ERROR) or the input is invalid
   *    (INVALID_REQUEST, e.g. a malformed address) → false;
   *  - anything else (RPC down, timeout, rate limit, unknown) → throws.
   */
  private async definiteCheck(label: string, call: () => Promise<unknown>): Promise<boolean> {
    try {
      return Boolean(await call());
    } catch (error) {
      const failure = classifyStellarError(error, label);
      if (failure.code === StellarErrorCode.CONTRACT_ERROR || failure.code === StellarErrorCode.INVALID_REQUEST) {
        return false;
      }
      throw failure;
    }
  }

  /** Check on-chain whether a student is enrolled in a course */
  async isEnrolledOnChain(studentAddress: string, courseId: string): Promise<boolean> {
    return this.definiteCheck('isEnrolledOnChain', async () => {
      const { nativeToScVal, Address } = await import('@stellar/stellar-sdk');
      let address: xdr.ScVal;
      try {
        address = new Address(studentAddress).toScVal();
      } catch (error) {
        throw new StellarIntegrationError(StellarErrorCode.INVALID_REQUEST, `Invalid Stellar address: ${studentAddress}`, 'isEnrolledOnChain', {}, error);
      }
      return this.simulateCall('is_enrolled', [address, nativeToScVal(courseId, { type: 'string' })]);
    });
  }

  /** Verify a certificate on-chain */
  async verifyCertificateOnChain(certificateId: string): Promise<boolean> {
    return this.definiteCheck('verifyCertificateOnChain', async () => {
      const { nativeToScVal } = await import('@stellar/stellar-sdk');
      return this.simulateCall('verify_certificate', [nativeToScVal(certificateId, { type: 'string' })]);
    });
  }

  /**
   * Look up a submitted transaction by hash and report whether it succeeded.
   * Used to confirm an admin-submitted refund (or other) transaction actually
   * landed on-chain before the backend marks it as processed.
   *
   * A transaction the network doesn't know returns `{ status: 'NOT_FOUND',
   * successful: false }`. When the RPC can't be reached this throws a
   * StellarIntegrationError instead of returning null (#247): callers used to
   * treat null as "nothing to check" and processed refunds unverified.
   */
  async getTransactionStatus(
    txHash: string,
  ): Promise<{ status: string; successful: boolean }> {
    if (!/^[0-9a-f]{64}$/i.test(txHash ?? '')) {
      throw new StellarIntegrationError(
        StellarErrorCode.INVALID_REQUEST,
        `Invalid transaction hash: ${txHash}`,
        'getTransactionStatus',
      );
    }
    const result = await this.withRetry(`getTransactionStatus(${txHash})`, () =>
      this.rpcClient.getTransaction(txHash),
    );
    return {
      status: result.status,
      successful: result.status === SorobanRpc.Api.GetTransactionStatus.SUCCESS,
    };
  }

  // ----------------------------------------------------------
  // USDC UTILITIES
  // ----------------------------------------------------------

  /** Convert stroops (i128 as string/bigint) to human-readable USDC */
  stroopsToUsdc(stroops: string | bigint, decimals = 2): string {
    const v = BigInt(stroops);
    const whole    = v / 10_000_000n;
    const fraction = (v % 10_000_000n).toString().padStart(7, '0');
    return parseFloat(`${whole}.${fraction}`).toFixed(decimals);
  }

  /** Convert human-readable USDC to stroops bigint */
  usdcToStroops(usdc: string | number): bigint {
    const [whole, fraction = ''] = String(usdc).split('.');
    const padded = fraction.padEnd(7, '0').slice(0, 7);
    return BigInt(whole) * 10_000_000n + BigInt(padded);
  }
}
