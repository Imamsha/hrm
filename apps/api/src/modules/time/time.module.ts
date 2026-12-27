import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { AttendanceService } from './attendance.service.js';
import { LeaveService } from './leave.service.js';
import { ShiftsService } from './shifts.service.js';
import {
  AttendanceController,
  LeaveController,
  ShiftsController,
  WfhController,
} from './time.controllers.js';
import { TIME_REMINDERS_QUEUE, TimeRemindersProcessor } from './time-reminders.processor.js';
import { TimeRemindersService } from './time-reminders.service.js';
import { TimeSettingsService } from './time-settings.service.js';
import { WfhService } from './wfh.service.js';

/** Shifts, attendance and leave (Phase 05); work from home and reminders (ADR-025). */
@Module({
  imports: [BullModule.registerQueue({ name: TIME_REMINDERS_QUEUE })],
  controllers: [ShiftsController, AttendanceController, LeaveController, WfhController],
  providers: [
    AuditService,
    ShiftsService,
    AttendanceService,
    LeaveService,
    WfhService,
    TimeSettingsService,
    TimeRemindersService,
    TimeRemindersProcessor,
  ],
  exports: [AttendanceService, LeaveService, WfhService],
})
export class TimeModule {}
