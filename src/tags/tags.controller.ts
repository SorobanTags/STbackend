import { Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { TagsService } from './tags.service';
import { CreateTagDto } from './dto/create-tag.dto';
import { RenameTagDto } from './dto/rename-tag.dto';
import { MergeTagsDto } from './dto/merge-tags.dto';

@Controller('tags')
export class TagsController {
  constructor(private readonly tagsService: TagsService) {}

  @Get()
  findAll() {
    return this.tagsService.findAll();
  }

  @Post()
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles('admin')
  create(@Body() dto: CreateTagDto) {
    return this.tagsService.create(dto);
  }

  @Patch(':id')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles('admin')
  rename(@Param('id', ParseIntPipe) id: number, @Body() dto: RenameTagDto) {
    return this.tagsService.rename(id, dto);
  }

  @Post(':id/merge')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles('admin')
  merge(@Param('id', ParseIntPipe) id: number, @Body() dto: MergeTagsDto) {
    return this.tagsService.merge(id, dto);
  }

  @Delete(':id')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles('admin')
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.tagsService.remove(id);
  }
}
