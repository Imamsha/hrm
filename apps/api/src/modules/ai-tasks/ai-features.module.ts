import { Module } from '@nestjs/common';
import { AssistantModule } from '../assistant/assistant.module.js';
import { AuditService } from '../audit/audit.service.js';
import { EmployeesModule } from '../employees/employees.module.js';
import { OperationsModule } from '../helpdesk/operations.module.js';
import { AiFeaturesController } from './ai-features.controller.js';
import { AiFeaturesService } from './ai-features.service.js';
import { AiTaskService } from './ai-task.service.js';
import { InsightsService } from './insights.service.js';

/** AI help inside the modules and workforce insights (Phase 12b, ADR-021). */
@Module({
  imports: [AssistantModule, EmployeesModule, OperationsModule],
  controllers: [AiFeaturesController],
  providers: [AuditService, AiTaskService, AiFeaturesService, InsightsService],
  exports: [AiTaskService],
})
export class AiFeaturesModule {}
