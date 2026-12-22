import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { SearchController } from './search.controller';
import { SearchService } from './search.service';
import { ContentSearchService } from './content-search.service';

@Module({
  imports: [ConfigModule],
  controllers: [SearchController],
  providers: [SearchService, ContentSearchService],
  exports: [SearchService],
})
export class SearchModule {}
