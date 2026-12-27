import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { runInTenantJobContext } from '../../infrastructure/queue/tenant-job.js';
import { TimeRemindersService } from './time-reminders.service.js';

export const TIME_REMINDERS_QUEUE = 'time-reminders';
export const TIME_REMINDERS_JOB = 'time.reminders';

/** Every 15 minutes, organization by organization; one failing tenant does not stop the rest. */
@Processor(TIME_REMINDERS_QUEUE, { concurrency: 1 })
export class TimeRemindersProcessor extends WorkerHost implements OnApplicationBootstrap {
  private readonly logger = new Logger(TimeRemindersProcessor.name);

  constructor(
    @InjectQueue(TIME_REMINDERS_QUEUE) private readonly queue: Queue,
    private readonly reminders: TimeRemindersService,
  ) {
    super();
  }

  async onApplicationBootstrap(): Promise<void> {
    if (process.env.NODE_ENV === 'test') return;
    await this.queue.upsertJobScheduler(
      TIME_REMINDERS_JOB,
      { every: 15 * 60_000 },
      { name: TIME_REMINDERS_JOB, data: {} },
    );
  }

  async process(job: Job): Promise<{ sent: number; failed: number }> {
    if (job.name !== TIME_REMINDERS_JOB) throw new Error(`Unknown reminder job: ${job.name}`);
    let sent = 0;
    let failed = 0;
    for (const organizationId of await this.reminders.tenants()) {
      try {
        sent += await runInTenantJobContext({ organizationId }, () =>
          this.reminders.run(organizationId),
        );
      } catch (err) {
        failed += 1;
        this.logger.error(
          `Reminders failed for organization ${organizationId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    if (sent) this.logger.log(`Sent ${String(sent)} time reminder(s)`);
    return { sent, failed };
  }
}
