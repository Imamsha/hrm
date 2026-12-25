import { BullModule } from '@nestjs/bullmq';
import { Global, Module } from '@nestjs/common';
import { EMAIL_QUEUE, EmailProcessor, MailService } from './mail.service.js';
import { NotificationsController } from './notifications.controller.js';
import { NotificationsProcessor } from './notifications.processor.js';
import { NOTIFICATIONS_QUEUE, NotificationsService } from './notifications.service.js';
import { PushDeliveryService } from './push-delivery.service.js';

/** E-mail (Phase 02) and the in-app inbox with Expo push (Phase 14b, ADR-024). Global: any module can notify. */
@Global()
@Module({
  imports: [
    BullModule.registerQueue({ name: EMAIL_QUEUE }),
    BullModule.registerQueue({ name: NOTIFICATIONS_QUEUE }),
  ],
  controllers: [NotificationsController],
  providers: [
    MailService,
    EmailProcessor,
    NotificationsService,
    PushDeliveryService,
    NotificationsProcessor,
  ],
  exports: [MailService, NotificationsService],
})
export class NotificationsModule {}
