import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { runInTenantJobContext } from '../../infrastructure/queue/tenant-job.js';
import { DELIVER_PUSH_JOB, NOTIFICATIONS_QUEUE, PUSH_SWEEP_JOB } from './notifications.service.js';
import { PushDeliveryService } from './push-delivery.service.js';

/**
 * Push delivery (ADR-024): a delayed job per tenant right after notifications are written, and a
 * sweep every minute for anything that job missed or that failed on the network.
 */
@Processor(NOTIFICATIONS_QUEUE, { concurrency: 1 })
export class NotificationsProcessor extends WorkerHost implements OnApplicationBootstrap {
  private readonly logger = new Logger(NotificationsProcessor.name);

  constructor(
    @InjectQueue(NOTIFICATIONS_QUEUE) private readonly queue: Queue,
    private readonly push: PushDeliveryService,
  ) {
    super();
  }

  async onApplicationBootstrap(): Promise<void> {
    if (process.env.NODE_ENV === 'test') return;
    await this.queue.upsertJobScheduler(
      PUSH_SWEEP_JOB,
      { every: 60_000 },
      { name: PUSH_SWEEP_JOB, data: {} },
    );
  }

  async process(job: Job<{ organizationId?: string }>): Promise<{ sent: number }> {
    if (job.name === DELIVER_PUSH_JOB && job.data.organizationId) {
      const org = job.data.organizationId;
      return {
        sent: await runInTenantJobContext({ organizationId: org }, () =>
          this.push.deliverPending(org),
        ),
      };
    }
    if (job.name !== PUSH_SWEEP_JOB) throw new Error(`Unknown notifications job: ${job.name}`);
    let sent = 0;
    for (const org of await this.push.tenantsWithPendingPush())
      sent += await runInTenantJobContext({ organizationId: org }, () =>
        this.push.deliverPending(org),
      );
    if (sent) this.logger.log(`Pushed ${String(sent)} notification(s) from the sweep`);
    return { sent };
  }
}
