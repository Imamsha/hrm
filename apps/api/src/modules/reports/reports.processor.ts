import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { runInTenantJobContext } from '../../infrastructure/queue/tenant-job.js';
import { ReportsService } from './reports.service.js';

export const REPORTS_QUEUE = 'reports';
export const SCHEDULE_SWEEP_JOB = 'reports.schedule-sweep';

/**
 * Every 15 minutes (ADR-022): runs due report schedules tenant by tenant, each as its owner, and
 * deletes report files whose 30 days have passed.
 */
@Processor(REPORTS_QUEUE, { concurrency: 1 })
export class ReportsProcessor extends WorkerHost implements OnApplicationBootstrap {
  private readonly logger = new Logger(ReportsProcessor.name);

  constructor(
    @InjectQueue(REPORTS_QUEUE) private readonly queue: Queue,
    private readonly reports: ReportsService,
  ) {
    super();
  }

  async onApplicationBootstrap(): Promise<void> {
    if (process.env.NODE_ENV === 'test') return;
    await this.queue.upsertJobScheduler(
      SCHEDULE_SWEEP_JOB,
      { every: 15 * 60_000 },
      { name: SCHEDULE_SWEEP_JOB, data: {} },
    );
  }

  async process(job: Job): Promise<{ ran: number; purged: number }> {
    if (job.name !== SCHEDULE_SWEEP_JOB) throw new Error(`Unknown reports job: ${job.name}`);
    let ran = 0;
    let purged = 0;
    for (const org of await this.reports.tenantsWithDueSchedules())
      ran += await runInTenantJobContext({ organizationId: org }, () =>
        this.reports.runDueSchedules(org),
      );
    for (const org of await this.reports.tenantsWithExpiredFiles())
      purged += await runInTenantJobContext({ organizationId: org }, () =>
        this.reports.purgeExpiredFiles(org),
      );
    if (ran || purged)
      this.logger.log(
        `Ran ${String(ran)} scheduled report(s); removed ${String(purged)} expired file(s)`,
      );
    return { ran, purged };
  }
}
