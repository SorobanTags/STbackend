import { Controller, Param, Post, UseGuards } from '@nestjs/common';
import { AdminGuard } from '../auth/admin.guard';
import { BadgesService } from './badges.service';

@Controller('admin/badges')
@UseGuards(AdminGuard)
export class BadgesController {
  constructor(private readonly badgesService: BadgesService) {}

  @Post(':id/revoke')
  async revoke(@Param('id') id: string) {
    return this.badgesService.revokeBadge(id);
  }
}
