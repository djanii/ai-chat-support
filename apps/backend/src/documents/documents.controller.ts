import {
  BadRequestException,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Body,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';

import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';

import { mkdirSync } from 'node:fs';

import { extname, join } from 'node:path';

import { randomUUID } from 'node:crypto';
import { DocumentsService } from './documents.service.js';
import { DocumentProcessingService } from './document-processing.service.js';

const uploadDirectory = join(process.cwd(), 'uploads');

@Controller('documents')
export class DocumentsController {
  constructor(
    private readonly documentsService: DocumentsService,
    private readonly documentProcessingService: DocumentProcessingService,
  ) {}

  @Post()
  @UseInterceptors(
    FileInterceptor('file', {
      storage: diskStorage({
        destination: (_req, _file, callback) => {
          mkdirSync(uploadDirectory, { recursive: true });
          callback(null, uploadDirectory);
        },

        filename: (_req, file, callback) => {
          const extension = extname(file.originalname).toLowerCase();

          callback(null, `${randomUUID()}${extension}`);
        },
      }),

      limits: {
        fileSize: 10 * 1024 * 1024,
      },

      fileFilter: (_req, file, callback) => {
        const extension = extname(file.originalname).toLowerCase();

        const isPdf =
          extension === '.pdf' && file.mimetype === 'application/pdf';

        const isTxt = extension === '.txt' && file.mimetype === 'text/plain';

        if (!isPdf && !isTxt) {
          return callback(
            new BadRequestException('Only PDF and TXT files are supported'),
            false,
          );
        }

        callback(null, true);
      },
    }),
  )
  async uploadDocument(
    @UploadedFile() file: Express.Multer.File,
    @Body('userId', new ParseUUIDPipe({ version: '4' })) userId: string,
  ) {
    if (!file) {
      throw new BadRequestException('File is required');
    }

    // 1. Save the file metadata in PostgreSQL
    const document = await this.documentsService.create(userId, file);

    // 2. Extract text, generate chunks and store them
    const processingResult = await this.documentsService.processDocument(
      document.id,
    );

    // 3. Return document metadata and processing information
    return {
      ...document,
      ...processingResult,
    };
  }

  @Get()
  async getDocuments(
    @Query('userId', new ParseUUIDPipe({ version: '4' }))
    userId: string,
  ) {
    return this.documentsService.findAllByUser(userId);
  }

  @Get(':id/extract')
  async extractDocument(@Param('id', ParseUUIDPipe) id: string) {
    const document = await this.documentsService.findById(id);

    const text = await this.documentProcessingService.extractText(
      document.storage_key,
      document.mime_type,
    );

    return {
      documentId: document.id,
      filename: document.filename,
      text,
    };
  }
}
