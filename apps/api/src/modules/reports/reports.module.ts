import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { AiFeaturesModule } from '../ai-tasks/ai-features.module.js';
import { AuditService } from '../audit/audit.service.js';
import { AnalyticsService } from './analytics.service.js';
import { ReportRunner } from './report-runner.service.js';
import { AnalyticsController, ReportsController } from './reports.controllers.js';
import { REPORTS_QUEUE, ReportsProcessor } from './reports.processor.js';
import { ReportsService } from './reports.service.js';

/** Analytics dashboards, report builder, registers and scheduled reports (Phase 13, ADR-022). */
@Module({
  imports: [BullModule.registerQueue({ name: REPORTS_QUEUE }), AiFeaturesModule],
  controllers: [ReportsController, AnalyticsController],
  providers: [AuditService, ReportRunner, ReportsService, AnalyticsService, ReportsProcessor],
  exports: [ReportsService],
})
export class ReportsModule {}
