import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  StreamableFile,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { PERMISSIONS } from '@hrm/shared-types';
import {
  analyticsDashboardSchema,
  analyticsQuerySchema,
  reportExportSchema,
  reportListQuerySchema,
  reportRunListQuerySchema,
  reportRunSchema,
  reportScheduleSchema,
  reportShareSchema,
  savedReportExportSchema,
  savedReportRunSchema,
  savedReportSchema,
} from '@hrm/validation';
import { z } from 'zod';
import { ZodValidationPipe } from '../../common/http/zod-validation.pipe.js';
import { CurrentPrincipal, RequireScopedPermissions } from '../access/decorators.js';
import type { AuthPrincipal } from '../access/principal.js';
import { contentDisposition } from '../employees/employees.controller.js';
import { AnalyticsService } from './analytics.service.js';
import { ReportsService } from './reports.service.js';

const P = PERMISSIONS;
const pipe = <S extends z.ZodType>(s: S) => new ZodValidationPipe(s);
const uuid = new ParseUUIDPipe();
type Out<S extends z.ZodType> = z.output<S>;
const searchQuery = z.object({ search: z.string().trim().max(200).optional() });
const dashboardParam = new ZodValidationPipe(analyticsDashboardSchema);

/**
 * Report builder, saved reports and registers, schedules and files (ADR-022). Every run uses the
 * caller's own access; scoped grants are accepted here and narrowed by each dataset.
 */
@ApiTags('Reports')
@ApiBearerAuth()
@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('datasets')
  @RequireScopedPermissions(P.REPORTS_REPORT_READ)
  datasets(@CurrentPrincipal() p: AuthPrincipal) {
    return this.reports.datasets(p);
  }

  @Post('run')
  @HttpCode(HttpStatus.OK)
  @RequireScopedPermissions(P.REPORTS_REPORT_MANAGE)
  run(
    @CurrentPrincipal() p: AuthPrincipal,
    @Body(pipe(reportRunSchema)) b: Out<typeof reportRunSchema>,
  ) {
    return this.reports.run(p, b);
  }

  @Post('export')
  @HttpCode(HttpStatus.OK)
  @RequireScopedPermissions(P.REPORTS_REPORT_MANAGE)
  async export(
    @CurrentPrincipal() p: AuthPrincipal,
    @Body(pipe(reportExportSchema)) b: Out<typeof reportExportSchema>,
  ) {
    const f = await this.reports.exportAdHoc(p, b);
    return new StreamableFile(f.body, {
      type: f.contentType,
      length: f.body.length,
      disposition: contentDisposition(f.fileName),
    });
  }

  @Post('summary')
  @HttpCode(HttpStatus.OK)
  @RequireScopedPermissions(P.REPORTS_REPORT_READ)
  summary(
    @CurrentPrincipal() p: AuthPrincipal,
    @Body(pipe(reportRunSchema)) b: Out<typeof reportRunSchema>,
  ) {
    return this.reports.summary(p, b);
  }

  @Get('recipients')
  @RequireScopedPermissions(P.REPORTS_REPORT_MANAGE)
  recipients(@Query(pipe(searchQuery)) q: Out<typeof searchQuery>) {
    return this.reports.recipients(q.search);
  }

  // ------------------------------------------------------------------------- saved

  @Get('saved')
  @RequireScopedPermissions(P.REPORTS_REPORT_READ)
  list(
    @CurrentPrincipal() p: AuthPrincipal,
    @Query(pipe(reportListQuerySchema)) q: Out<typeof reportListQuerySchema>,
  ) {
    return this.reports.list(p, q.kind);
  }

  @Post('saved')
  @RequireScopedPermissions(P.REPORTS_REPORT_MANAGE)
  create(
    @CurrentPrincipal() p: AuthPrincipal,
    @Body(pipe(savedReportSchema)) b: Out<typeof savedReportSchema>,
  ) {
    return this.reports.create(p, b);
  }

  @Get('saved/:id')
  @RequireScopedPermissions(P.REPORTS_REPORT_READ)
  get(@CurrentPrincipal() p: AuthPrincipal, @Param('id', uuid) id: string) {
    return this.reports.get(p, id);
  }

  @Put('saved/:id')
  @RequireScopedPermissions(P.REPORTS_REPORT_MANAGE)
  update(
    @CurrentPrincipal() p: AuthPrincipal,
    @Param('id', uuid) id: string,
    @Body(pipe(savedReportSchema)) b: Out<typeof savedReportSchema>,
  ) {
    return this.reports.update(p, id, b);
  }

  @Delete('saved/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequireScopedPermissions(P.REPORTS_REPORT_MANAGE)
  archive(@CurrentPrincipal() p: AuthPrincipal, @Param('id', uuid) id: string) {
    return this.reports.archive(p, id);
  }

  @Put('saved/:id/shares')
  @RequireScopedPermissions(P.REPORTS_REPORT_MANAGE)
  share(
    @CurrentPrincipal() p: AuthPrincipal,
    @Param('id', uuid) id: string,
    @Body(pipe(reportShareSchema)) b: Out<typeof reportShareSchema>,
  ) {
    return this.reports.share(p, id, b);
  }

  @Post('saved/:id/run')
  @HttpCode(HttpStatus.OK)
  @RequireScopedPermissions(P.REPORTS_REPORT_READ)
  runSaved(
    @CurrentPrincipal() p: AuthPrincipal,
    @Param('id', uuid) id: string,
    @Body(pipe(savedReportRunSchema)) b: Out<typeof savedReportRunSchema>,
  ) {
    return this.reports.runSaved(p, id, b);
  }

  @Post('saved/:id/export')
  @RequireScopedPermissions(P.REPORTS_REPORT_READ)
  exportSaved(
    @CurrentPrincipal() p: AuthPrincipal,
    @Param('id', uuid) id: string,
    @Body(pipe(savedReportExportSchema)) b: Out<typeof savedReportExportSchema>,
  ) {
    return this.reports.exportSaved(p, id, b);
  }

  // ------------------------------------------------------------------------- schedules

  @Get('saved/:id/schedules')
  @RequireScopedPermissions(P.REPORTS_REPORT_MANAGE)
  schedules(@CurrentPrincipal() p: AuthPrincipal, @Param('id', uuid) id: string) {
    return this.reports.schedules(p, id);
  }

  @Post('saved/:id/schedules')
  @RequireScopedPermissions(P.REPORTS_REPORT_MANAGE)
  createSchedule(
    @CurrentPrincipal() p: AuthPrincipal,
    @Param('id', uuid) id: string,
    @Body(pipe(reportScheduleSchema)) b: Out<typeof reportScheduleSchema>,
  ) {
    return this.reports.createSchedule(p, id, b);
  }

  @Put('schedules/:id')
  @RequireScopedPermissions(P.REPORTS_REPORT_MANAGE)
  updateSchedule(
    @CurrentPrincipal() p: AuthPrincipal,
    @Param('id', uuid) id: string,
    @Body(pipe(reportScheduleSchema)) b: Out<typeof reportScheduleSchema>,
  ) {
    return this.reports.updateSchedule(p, id, b);
  }

  @Delete('schedules/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequireScopedPermissions(P.REPORTS_REPORT_MANAGE)
  archiveSchedule(@CurrentPrincipal() p: AuthPrincipal, @Param('id', uuid) id: string) {
    return this.reports.archiveSchedule(p, id);
  }

  // ------------------------------------------------------------------------- runs (files)

  /** Signed-in members only; the service checks the data permissions (recipients included). */
  @Get('runs')
  runs(
    @CurrentPrincipal() p: AuthPrincipal,
    @Query(pipe(reportRunListQuerySchema)) q: Out<typeof reportRunListQuerySchema>,
  ) {
    return this.reports.runs(p, q);
  }

  @Get('runs/:id')
  run1(@CurrentPrincipal() p: AuthPrincipal, @Param('id', uuid) id: string) {
    return this.reports.run1(p, id);
  }

  @Get('runs/:id/download')
  async download(@CurrentPrincipal() p: AuthPrincipal, @Param('id', uuid) id: string) {
    const f = await this.reports.download(p, id);
    return new StreamableFile(f.stream, {
      type: f.contentType,
      ...(f.size ? { length: f.size } : {}),
      disposition: contentDisposition(f.fileName),
    });
  }
}

@ApiTags('Analytics')
@ApiBearerAuth()
@Controller('analytics')
export class AnalyticsController {
  constructor(private readonly analytics: AnalyticsService) {}

  @Get('dashboards')
  @RequireScopedPermissions(P.ANALYTICS_DASHBOARD_READ)
  list(@CurrentPrincipal() p: AuthPrincipal) {
    return this.analytics.list(p);
  }

  @Get('dashboards/:id')
  @RequireScopedPermissions(P.ANALYTICS_DASHBOARD_READ)
  dashboard(
    @CurrentPrincipal() p: AuthPrincipal,
    @Param('id', dashboardParam) id: Out<typeof analyticsDashboardSchema>,
    @Query(pipe(analyticsQuerySchema)) q: Out<typeof analyticsQuerySchema>,
  ) {
    return this.analytics.dashboard(p, id, q);
  }

  @Post('dashboards/:id/summary')
  @HttpCode(HttpStatus.OK)
  @RequireScopedPermissions(P.ANALYTICS_DASHBOARD_READ)
  summary(
    @CurrentPrincipal() p: AuthPrincipal,
    @Param('id', dashboardParam) id: Out<typeof analyticsDashboardSchema>,
    @Body(pipe(analyticsQuerySchema)) q: Out<typeof analyticsQuerySchema>,
  ) {
    return this.analytics.summary(p, id, q);
  }
}
