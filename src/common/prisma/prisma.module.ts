import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';
import { ShardRouterService } from './sharding/shard-router.service';
import { ShardManagerService } from './sharding/shard-manager.service';

@Global()
@Module({
  providers: [PrismaService, ShardRouterService, ShardManagerService],
  exports: [PrismaService, ShardRouterService, ShardManagerService],
})
export class PrismaModule {}
