import { Body, Controller, Get, Param, ParseIntPipe, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ExcelService, XLSX_MIME } from './excel.service';
import { JobsService } from './jobs.service';
import { SettingsService } from './settings.service';

function sendWorkbook(res: Response, fileName: string, buffer: Buffer): void {
  res.setHeader('Content-Type', XLSX_MIME);
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(buffer);
}

@Controller()
export class JobsController {
  constructor(
    private readonly jobs: JobsService,
    private readonly excel: ExcelService,
    private readonly settings: SettingsService,
  ) {}

  /** Ajuste de posición de impresión (mm) que se aplica a todo lo que imprime la estación. */
  @Get('settings/print-offset')
  getPrintOffset() {
    return this.settings.getPrintOffset();
  }

  @Put('settings/print-offset')
  setPrintOffset(@Body() body: unknown) {
    return this.settings.setPrintOffset(body);
  }

  /** Plantilla de Excel para la carga masiva (columnas EPC, QR y Referencia). */
  @Get('imports/template')
  async importTemplate(@Res() res: Response) {
    sendWorkbook(res, 'plantilla-carga-masiva.xlsx', await this.excel.templateWorkbook());
  }

  /** Lee y valida un Excel sin crear ningún trabajo. */
  @Post('imports/parse')
  parseImport(@Body() body: unknown) {
    return this.excel.parseImport(body);
  }

  @Get('templates')
  templates() {
    return this.jobs.templates();
  }

  /** Imagen de la etiqueta sin imprimir ni grabar el chip. */
  @Post('preview')
  preview(@Body() body: unknown) {
    return this.jobs.preview(body);
  }

  /** 201 si el trabajo es nuevo; 200 con el mismo trabajo si la clave de idempotencia ya se usó. */
  @Post('jobs')
  create(@Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const { job, replayed } = this.jobs.create(body);
    res.status(replayed ? 200 : 201);
    return { ...job, replayed };
  }

  @Get('jobs')
  list(@Query('limit') limit?: string) {
    return this.jobs.list(Number.parseInt(limit ?? '20', 10));
  }

  @Get('jobs/:id')
  get(@Param('id', ParseIntPipe) id: number) {
    return this.jobs.get(id);
  }

  @Post('jobs/:id/items/:line/verify')
  verify(@Param('id', ParseIntPipe) id: number, @Param('line', ParseIntPipe) line: number, @Body() body: unknown) {
    return this.jobs.verify(id, line, body);
  }

  /** Lectura con pistola de cualquier tag del lote: la estación busca su línea por el EPC. */
  @Post('jobs/:id/scan')
  scan(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    return this.jobs.scan(id, body);
  }

  @Post('jobs/:id/stop')
  stop(@Param('id', ParseIntPipe) id: number) {
    return this.jobs.stop(id);
  }

  /** Excel con el resultado por etiqueta (incluye TID) y una hoja con lo no grabado. */
  @Get('jobs/:id/export')
  async export(@Param('id', ParseIntPipe) id: number, @Res() res: Response) {
    const { fileName, buffer } = await this.excel.resultsWorkbook(id);
    sendWorkbook(res, fileName, buffer);
  }
}
