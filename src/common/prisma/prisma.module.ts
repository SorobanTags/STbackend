import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';
import { ShardRouterService } from './sharding/shard-router.service';
import { ShardManagerService } from './sharding/shard-manager.service';
import { PartitionMaintenanceService } from './partition-maintenance.service';
import { DatabaseAdminController } from './database-admin.controller';

@Global()
@Module({
  controllers: [DatabaseAdminController],
  providers: [
    PrismaService,
    ShardRouterService,
    ShardManagerService,
    PartitionMaintenanceService,
  ],
  exports: [
    PrismaService,
    ShardRouterService,
    ShardManagerService,
    PartitionMaintenanceService,
  ],
})
export class PrismaModule {}
