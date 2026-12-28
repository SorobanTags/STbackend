import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { SearchService } from './search.service';
import { AutocompleteQueryDto } from './dto/autocomplete-query.dto';
import { PublicRateLimit } from '../../common/decorators/public-rate-limit.decorator';

@ApiTags('courses')
@Controller('courses/search')
export class SearchController {
  constructor(private readonly searchService: SearchService) {}

  @Get('autocomplete')
  @PublicRateLimit({ limit: 60 })
  @ApiOperation({ summary: 'Get ranked autocomplete suggestions for course search' })
  @ApiQuery({ name: 'q', required: true, description: 'Partial course search query; minimum 2 characters' })
  autocomplete(@Query('q') query: string, @Query() { limit }: AutocompleteQueryDto) {
    return this.searchService.autocomplete(query, limit);
  }
}
