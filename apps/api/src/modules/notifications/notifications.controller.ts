import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  notificationListQuerySchema,
  notificationPreferencesSchema,
  registerPushDeviceSchema,
  unregisterPushDeviceSchema,
} from '@hrm/validation';
import type { z } from 'zod';
import { ZodValidationPipe } from '../../common/http/zod-validation.pipe.js';
import { CurrentPrincipal } from '../access/decorators.js';
import type { AuthPrincipal } from '../access/principal.js';
import { NotificationsService } from './notifications.service.js';

const pipe = <S extends z.ZodType>(s: S) => new ZodValidationPipe(s);
type Out<S extends z.ZodType> = z.output<S>;

/** Each member's own inbox, push settings and phones (no permission beyond membership). */
@ApiTags('Notifications')
@ApiBearerAuth()
@Controller('me')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get('notifications')
  list(
    @CurrentPrincipal() p: AuthPrincipal,
    @Query(pipe(notificationListQuerySchema)) q: Out<typeof notificationListQuerySchema>,
  ) {
    return this.notifications.list(p, q);
  }

  @Get('notifications/unread-count')
  unread(@CurrentPrincipal() p: AuthPrincipal) {
    return this.notifications.unreadCount(p);
  }

  @Post('notifications/read-all')
  @HttpCode(200)
  readAll(@CurrentPrincipal() p: AuthPrincipal) {
    return this.notifications.markAllRead(p);
  }

  @Post('notifications/:id/read')
  @HttpCode(200)
  read(@CurrentPrincipal() p: AuthPrincipal, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.notifications.markRead(p, id);
  }

  @Get('notification-preferences')
  preferences(@CurrentPrincipal() p: AuthPrincipal) {
    return this.notifications.preferences(p);
  }

  @Put('notification-preferences')
  setPreferences(
    @CurrentPrincipal() p: AuthPrincipal,
    @Body(pipe(notificationPreferencesSchema)) b: Out<typeof notificationPreferencesSchema>,
  ) {
    return this.notifications.setPreferences(p, b);
  }

  @Get('push-devices')
  devices(@CurrentPrincipal() p: AuthPrincipal) {
    return this.notifications.devices(p);
  }

  @Post('push-devices')
  register(
    @CurrentPrincipal() p: AuthPrincipal,
    @Body(pipe(registerPushDeviceSchema)) b: Out<typeof registerPushDeviceSchema>,
  ) {
    return this.notifications.registerDevice(p, b);
  }

  @Post('push-devices/unregister')
  @HttpCode(200)
  unregister(
    @CurrentPrincipal() p: AuthPrincipal,
    @Body(pipe(unregisterPushDeviceSchema)) b: Out<typeof unregisterPushDeviceSchema>,
  ) {
    return this.notifications.unregisterDevice(p, b.token);
  }
}
