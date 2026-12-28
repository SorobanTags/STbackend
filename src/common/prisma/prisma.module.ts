import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';
import { QueryOptimizerService } from './query-optimizer.service';
import { ShardRouterService } from './sharding/shard-router.service';
import { ShardManagerService } from './sharding/shard-manager.service';
import { PartitionMaintenanceService } from './partition-maintenance.service';
import { DatabaseAdminController } from './database-admin.controller';

@Global()
@Module({
  controllers: [DatabaseAdminController],
  providers: [
    PrismaService,
    QueryOptimizerService,
    ShardRouterService,
    ShardManagerService,
    PartitionMaintenanceService,
  ],
  exports: [
    PrismaService,
    QueryOptimizerService,
    ShardRouterService,
    ShardManagerService,
    PartitionMaintenanceService,
  ],
})
export class PrismaModule {}
