import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { PERMISSIONS as P } from '@hrm/shared-types';
import {
  goalIdeasSchema,
  insightsQuerySchema,
  jobDraftSchema,
  ticketTriageSchema,
  writingCheckSchema,
} from '@hrm/validation';
import { z } from 'zod';
import { ZodValidationPipe } from '../../common/http/zod-validation.pipe.js';
import { CurrentPrincipal, RequirePermissions } from '../access/decorators.js';
import type { AuthPrincipal } from '../access/principal.js';
import type { UploadedFileLike } from '../employees/employee-documents.service.js';
import { AiFeaturesService } from './ai-features.service.js';
import { InsightsService } from './insights.service.js';

const SELF = P.EMPLOYEES_SELF_ACCESS;
const pipe = <S extends z.ZodType>(s: S) => new ZodValidationPipe(s);
const uuid = new ParseUUIDPipe();
type Out<S extends z.ZodType> = z.output<S>;
const upload = FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 + 1, files: 1 } });
const resumeForm = z.object({ candidateId: z.uuid().optional() });

/** AI suggestions inside the modules and workforce insights (Phase 12b, ADR-021). */
@ApiTags('AI')
@ApiBearerAuth()
@Controller('ai')
export class AiFeaturesController {
  constructor(
    private readonly features: AiFeaturesService,
    private readonly insights: InsightsService,
  ) {}

  /** Upload a résumé (`file`) or name a candidate whose stored résumé to read (`candidateId`). */
  @Post('recruitment/resume-parse')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(P.RECRUITMENT_CANDIDATE_MANAGE)
  @UseInterceptors(upload)
  parseResume(
    @CurrentPrincipal() p: AuthPrincipal,
    @UploadedFile() file: UploadedFileLike | undefined,
    @Body(pipe(resumeForm)) b: Out<typeof resumeForm>,
  ) {
    return this.features.parseResume(p, { file, candidateId: file ? undefined : b.candidateId });
  }

  @Post('recruitment/applications/:id/match')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(P.RECRUITMENT_CANDIDATE_READ)
  match(@CurrentPrincipal() p: AuthPrincipal, @Param('id', uuid) id: string) {
    return this.features.matchApplication(p, id);
  }

  @Post('recruitment/job-draft')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(P.RECRUITMENT_OPENING_MANAGE)
  jobDraft(
    @CurrentPrincipal() p: AuthPrincipal,
    @Body(pipe(jobDraftSchema)) b: Out<typeof jobDraftSchema>,
  ) {
    return this.features.draftJob(p, b);
  }

  @Post('expenses/receipt-read')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(SELF)
  @UseInterceptors(upload)
  readReceipt(
    @CurrentPrincipal() p: AuthPrincipal,
    @UploadedFile() file: UploadedFileLike | undefined,
  ) {
    return this.features.readReceipt(p, file);
  }

  @Post('helpdesk/triage')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(SELF)
  triage(
    @CurrentPrincipal() p: AuthPrincipal,
    @Body(pipe(ticketTriageSchema)) b: Out<typeof ticketTriageSchema>,
  ) {
    return this.features.triageTicket(p, b);
  }

  /** Agents only: the helpdesk access rules decide (`can.work`). */
  @Post('helpdesk/tickets/:id/reply-draft')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(SELF)
  replyDraft(@CurrentPrincipal() p: AuthPrincipal, @Param('id', uuid) id: string) {
    return this.features.draftReply(p, id);
  }

  @Post('performance/writing-check')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(SELF)
  writingCheck(
    @CurrentPrincipal() p: AuthPrincipal,
    @Body(pipe(writingCheckSchema)) b: Out<typeof writingCheckSchema>,
  ) {
    return this.features.checkWriting(p, b);
  }

  @Post('performance/goal-ideas')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(SELF)
  goalIdeas(
    @CurrentPrincipal() p: AuthPrincipal,
    @Body(pipe(goalIdeasSchema)) b: Out<typeof goalIdeasSchema>,
  ) {
    return this.features.goalIdeas(p, b);
  }

  @Post('engagement/surveys/:id/themes')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(P.ENGAGEMENT_SURVEY_MANAGE)
  surveyThemes(@CurrentPrincipal() p: AuthPrincipal, @Param('id', uuid) id: string) {
    return this.features.surveyThemes(p, id);
  }

  /** Aggregate figures; works without AI. */
  @Get('insights')
  @RequirePermissions(P.AI_INSIGHTS_READ)
  workforce(@Query(pipe(insightsQuerySchema)) q: Out<typeof insightsQuerySchema>) {
    return this.insights.figures(q);
  }

  @Post('insights/narrative')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(P.AI_INSIGHTS_READ)
  narrative(
    @CurrentPrincipal() p: AuthPrincipal,
    @Body(pipe(insightsQuerySchema)) b: Out<typeof insightsQuerySchema>,
  ) {
    return this.insights.narrative(p, b);
  }
}
