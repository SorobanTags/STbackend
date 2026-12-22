// external-transcode.client.ts — issue #208: client for an HTTP transcoding service
//
// Contract (kept deliberately small so any provider can sit behind an adapter):
//
//   POST {TRANSCODE_SERVICE_URL}/jobs
//   Authorization: Bearer {TRANSCODE_SERVICE_API_KEY}
//   { "sourceUrl", "presets": [{ name, size, videoBitrate }], "callbackUrl",
//     "metadata": { "videoId" } }
//   → 2xx { "id": "<provider job id>" }
//
// The service then calls back POST {TRANSCODE_CALLBACK_BASE_URL}/webhooks/transcode,
// signed with WEBHOOK_SECRET_TRANSCODE (see TranscodeWebhookDto).
import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface TranscodePreset {
  name: string;
  size: string;
  videoBitrate: string;
}

export interface ExternalTranscodeRequest {
  videoId: string;
  sourceUrl: string;
  presets: TranscodePreset[];
}

@Injectable()
export class ExternalTranscodeClient {
  private readonly logger = new Logger(ExternalTranscodeClient.name);

  constructor(private readonly config: ConfigService) {}

  get isConfigured(): boolean {
    return Boolean(this.config.get<string>('TRANSCODE_SERVICE_URL'));
  }

  async submit(request: ExternalTranscodeRequest): Promise<string> {
    const baseUrl = this.config.get<string>('TRANSCODE_SERVICE_URL');
    if (!baseUrl) {
      throw new ServiceUnavailableException('TRANSCODE_SERVICE_URL is not configured');
    }
    const callbackBase = this.config.get<string>('TRANSCODE_CALLBACK_BASE_URL', '');
    const apiKey = this.config.get<string>('TRANSCODE_SERVICE_API_KEY');

    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/jobs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({
        sourceUrl: request.sourceUrl,
        presets: request.presets,
        callbackUrl: `${callbackBase.replace(/\/+$/, '')}/webhooks/transcode`,
        metadata: { videoId: request.videoId },
      }),
      signal: AbortSignal.timeout(15_000),
    });

    if (!response.ok) {
      // Thrown errors make BullMQ retry the job with its backoff.
      throw new Error(`Transcoding service rejected job for ${request.videoId}: HTTP ${response.status}`);
    }
    const body = (await response.json().catch(() => ({}))) as { id?: unknown; jobId?: unknown };
    const id = body.id ?? body.jobId;
    if (typeof id !== 'string' || !id) {
      throw new Error('Transcoding service response had no job id');
    }
    this.logger.log(`Video ${request.videoId} submitted to external transcoder as ${id}`);
    return id;
  }
}
