import { Global, Module } from '@nestjs/common';
import { ShardRouterService } from './shard-router.service';
import { ShardManagerService } from './shard-manager.service';

@Global()
@Module({
  providers: [ShardRouterService, ShardManagerService],
  exports: [ShardRouterService, ShardManagerService],
})
export class ShardingModule {}
