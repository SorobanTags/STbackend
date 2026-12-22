import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { UploadsService } from './uploads.service';
import { CdnService } from './cdn.service';
import { CdnController } from './cdn.controller';
import { VirusScanService } from './virus-scan.service';
import { VideoTranscodeService, VideoTranscodeProcessor, TRANSCODE_QUEUE } from './video-transcode.service';
import { VideoThumbnailService } from './video-thumbnail.service';
import { FILE_PROCESSING_QUEUE } from '../../common/queue/queue.constants';
import { FileProcessingProcessor, FileProcessingService } from './file-processing.service';
import { FilesController } from './files.controller';

@Module({
  imports: [
    BullModule.registerQueue({ name: TRANSCODE_QUEUE }, { name: FILE_PROCESSING_QUEUE }),
  ],
  controllers: [CdnController, FilesController],
  providers: [
    UploadsService,
    CdnService,
    VirusScanService,
    VideoTranscodeService,
    VideoTranscodeProcessor,
    VideoThumbnailService,
    FileProcessingService,
    FileProcessingProcessor,
  ],
  exports: [
    FileProcessingService,
    UploadsService,
    CdnService,
    VirusScanService,
    VideoTranscodeService,
    VideoThumbnailService,
  ],
})
export class UploadsModule {}
