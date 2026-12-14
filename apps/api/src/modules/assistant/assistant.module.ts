import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { BullModule } from '@nestjs/bullmq';
import { Logger, Module, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import {
  runInTenantJobContext,
  type TenantJobData,
} from '../../infrastructure/queue/tenant-job.js';
import { AuditService } from '../audit/audit.service.js';
import { DocumentsModule } from '../documents/documents.module.js';
import { EmployeesModule } from '../employees/employees.module.js';
import { OperationsModule } from '../helpdesk/operations.module.js';
import { TimeModule } from '../time/time.module.js';
import { AI_QUEUE, INDEX_SWEEP_JOB, INDEX_TENANT_JOB } from './ai-jobs.js';
import { AiPlatformService } from './ai-platform.service.js';
import { AssistantTools } from './assistant-tools.js';
import { AssistantController } from './assistant.controller.js';
import { AssistantService } from './assistant.service.js';
import { KnowledgeService } from './knowledge.service.js';

/** Keeps the knowledge index of AI-enabled tenants up to date (ADR-020). */
@Processor(AI_QUEUE, { concurrency: 1 })
export class KnowledgeIndexProcessor extends WorkerHost implements OnApplicationBootstrap {
  private readonly logger = new Logger(KnowledgeIndexProcessor.name);

  constructor(
    @InjectQueue(AI_QUEUE) private readonly queue: Queue,
    private readonly knowledge: KnowledgeService,
  ) {
    super();
  }

  async onApplicationBootstrap(): Promise<void> {
    if (process.env.NODE_ENV === 'test') return;
    await this.queue.upsertJobScheduler(
      INDEX_SWEEP_JOB,
      { every: 10 * 60_000 },
      { name: INDEX_SWEEP_JOB, data: {} },
    );
  }

  async process(job: Job): Promise<{ indexed: number; removed: number }> {
    const orgs =
      job.name === INDEX_SWEEP_JOB
        ? await this.knowledge.tenantsWithAi()
        : job.name === INDEX_TENANT_JOB
          ? [(job.data as TenantJobData).organizationId]
          : null;
    if (!orgs) throw new Error(`Unknown AI job: ${job.name}`);
    const total = { indexed: 0, removed: 0 };
    for (const org of orgs) {
      const r = await runInTenantJobContext(
        job.name === INDEX_TENANT_JOB ? (job.data as TenantJobData) : { organizationId: org },
        () => this.knowledge.indexTenant(org),
      );
      total.indexed += r.indexed;
      total.removed += r.removed;
    }
    if (total.indexed || total.removed)
      this.logger.log(
        `Knowledge index: ${String(total.indexed)} rebuilt, ${String(total.removed)} removed`,
      );
    return total;
  }
}

/** AI platform administration and the HR assistant (Phase 12a, ADR-020). */
@Module({
  imports: [
    EmployeesModule,
    TimeModule,
    DocumentsModule,
    OperationsModule,
    BullModule.registerQueue({ name: AI_QUEUE }),
  ],
  controllers: [AssistantController],
  providers: [
    AuditService,
    AiPlatformService,
    KnowledgeService,
    AssistantTools,
    AssistantService,
    KnowledgeIndexProcessor,
  ],
  exports: [AiPlatformService, KnowledgeService],
})
export class AssistantModule {}
