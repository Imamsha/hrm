import { InjectQueue } from '@nestjs/bullmq';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { PERMISSIONS as P } from '@hrm/shared-types';
import { aiMessageSchema, aiSettingsSchema, aiUsageQuerySchema } from '@hrm/validation';
import type { Queue } from 'bullmq';
import type { z } from 'zod';
import { ZodValidationPipe } from '../../common/http/zod-validation.pipe.js';
import { tenantJobContext } from '../../infrastructure/queue/tenant-job.js';
import { CurrentPrincipal, RequirePermissions } from '../access/decorators.js';
import type { AuthPrincipal } from '../access/principal.js';
import { AuditService } from '../audit/audit.service.js';
import { PrismaService } from '../../infrastructure/database/prisma.service.js';
import { AiPlatformService } from './ai-platform.service.js';
import { AssistantService } from './assistant.service.js';
import { AI_QUEUE, INDEX_TENANT_JOB } from './ai-jobs.js';
import { KnowledgeService } from './knowledge.service.js';

const pipe = <S extends z.ZodType>(s: S) => new ZodValidationPipe(s);
const uuid = new ParseUUIDPipe();
type Out<S extends z.ZodType> = z.output<S>;

/** AI platform and HR assistant (Phase 12a, ADR-020). */
@ApiTags('AI')
@ApiBearerAuth()
@Controller('ai')
export class AssistantController {
  constructor(
    private readonly platform: AiPlatformService,
    private readonly assistant: AssistantService,
    private readonly knowledge: KnowledgeService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @InjectQueue(AI_QUEUE) private readonly queue: Queue,
  ) {}

  /** What AI the caller can use (any member: drives the UI). */
  @Get('status')
  status(@CurrentPrincipal() p: AuthPrincipal) {
    return this.platform.status(p);
  }

  // ---------------------------------------------------------------------------- administration

  @Get('settings')
  @RequirePermissions(P.AI_SETTINGS_MANAGE)
  settings() {
    return this.platform.settings();
  }

  @Put('settings')
  @RequirePermissions(P.AI_SETTINGS_MANAGE)
  async updateSettings(
    @CurrentPrincipal() p: AuthPrincipal,
    @Body(pipe(aiSettingsSchema)) b: Out<typeof aiSettingsSchema>,
  ) {
    const s = await this.platform.updateSettings(p, b);
    if (s.enabled) await this.queue.add(INDEX_TENANT_JOB, tenantJobContext());
    return s;
  }

  @Get('knowledge')
  @RequirePermissions(P.AI_SETTINGS_MANAGE)
  sources() {
    return this.knowledge.sources();
  }

  @Post('knowledge/reindex')
  @RequirePermissions(P.AI_SETTINGS_MANAGE)
  @HttpCode(HttpStatus.ACCEPTED)
  async reindex() {
    const s = await this.platform.settings();
    if (!s.enabled) return { queued: false };
    await this.prisma.withTenant((tx) =>
      this.audit.record(tx, { action: 'ai.knowledge.reindex', entityType: 'knowledge_sources' }),
    );
    await this.queue.add(INDEX_TENANT_JOB, tenantJobContext());
    return { queued: true };
  }

  @Get('usage')
  @RequirePermissions(P.AI_USAGE_READ)
  usage(@Query(pipe(aiUsageQuerySchema)) q: Out<typeof aiUsageQuerySchema>) {
    return this.platform.usage(q.month);
  }

  // ---------------------------------------------------------------------------- assistant

  @Get('conversations')
  @RequirePermissions(P.AI_ASSISTANT_USE)
  list(@CurrentPrincipal() p: AuthPrincipal) {
    return this.assistant.list(p);
  }

  @Post('conversations')
  @RequirePermissions(P.AI_ASSISTANT_USE)
  start(
    @CurrentPrincipal() p: AuthPrincipal,
    @Body(pipe(aiMessageSchema)) b: Out<typeof aiMessageSchema>,
  ) {
    return this.assistant.start(p, b.message);
  }

  @Get('conversations/:id')
  @RequirePermissions(P.AI_ASSISTANT_USE)
  get(@CurrentPrincipal() p: AuthPrincipal, @Param('id', uuid) id: string) {
    return this.assistant.get(p, id);
  }

  @Post('conversations/:id/messages')
  @RequirePermissions(P.AI_ASSISTANT_USE)
  @HttpCode(HttpStatus.OK)
  send(
    @CurrentPrincipal() p: AuthPrincipal,
    @Param('id', uuid) id: string,
    @Body(pipe(aiMessageSchema)) b: Out<typeof aiMessageSchema>,
  ) {
    return this.assistant.send(p, id, b.message);
  }

  @Post('conversations/:id/archive')
  @RequirePermissions(P.AI_ASSISTANT_USE)
  @HttpCode(HttpStatus.OK)
  archive(@CurrentPrincipal() p: AuthPrincipal, @Param('id', uuid) id: string) {
    return this.assistant.archive(p, id);
  }
}
