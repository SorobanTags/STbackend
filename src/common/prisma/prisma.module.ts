import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';
import { PartitionMaintenanceService } from './partition-maintenance.service';
import { DatabaseAdminController } from './database-admin.controller';

@Global()
@Module({
  controllers: [DatabaseAdminController],
  providers: [PrismaService, PartitionMaintenanceService],
  exports: [PrismaService, PartitionMaintenanceService],
})
export class PrismaModule {}
