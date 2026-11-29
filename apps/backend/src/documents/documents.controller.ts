import {
  BadRequestException,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Query,
  UploadedFile,
  UseInterceptors,
  UseGuards,
  Logger,
  Body,
  HttpException,
  HttpCode,
  Delete,
} from '@nestjs/common';

import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';

import { mkdirSync } from 'node:fs';
import { unlink } from 'node:fs/promises';

import { extname, join } from 'node:path';

import { randomUUID } from 'node:crypto';
import { DocumentsService } from './documents.service.js';
import { DocumentProcessingService } from './document-processing.service.js';
import { DocumentRetrievalService } from './document-retrieval.service.js';
import { SearchDocumentsDto } from '../auth/dto/search-documents.dto.js';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import type { AuthenticatedRequest } from '../auth/interfaces/authenticated-request.interface.js';

import { PaginationDto } from './dto/pagination.dto.js';

const uploadDirectory = join(process.cwd(), 'uploads');

@UseGuards(JwtAuthGuard)
@Controller('documents')
export class DocumentsController {
  private readonly logger = new Logger(DocumentsController.name);

  constructor(
    private readonly documentsService: DocumentsService,
    private readonly documentProcessingService: DocumentProcessingService,
    private readonly documentRetrievalService: DocumentRetrievalService,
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
    @Req() request: AuthenticatedRequest,
  ) {
    if (!file) {
      throw new BadRequestException('File is required');
    }

    try {
      await this.documentProcessingService.validateFile(
        file.path,
        file.mimetype,
      );
    } catch (error) {
      this.logger.warn(
        'Upload validation failed',
        error instanceof HttpException
          ? error.message
          : 'Unknown validation error',
      );
      try {
        await unlink(file.path);
      } catch (cleanupError) {
        this.logger.error(
          `Failed to remove invalid uploaded file: ${file.path}`,
          cleanupError,
        );
      }

      throw error;
    }

    // Save file metadata in PostgreSQL
    const document = await this.documentsService.create(request.user.id, file);

    // Return without starting document processing
    return document;
  }

  @Post(':id/process')
  async processDocument(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.documentsService.processDocument(id, request.user.id);
  }

  @Get()
  async getDocuments(
    @Req() request: AuthenticatedRequest,
    @Query() paginationDto: PaginationDto,
  ) {
    return this.documentsService.findAllByUser(
      request.user.id,
      paginationDto.page,
      paginationDto.limit,
    );
  }

  @Get(':id/extract')
  async extractDocument(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() request: AuthenticatedRequest,
  ) {
    const document = await this.documentsService.findById(id, request.user.id);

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

  @Delete(':id')
  @HttpCode(204)
  async deleteDocument(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<void> {
    await this.documentsService.deleteDocument(id, request.user.id);
  }

  @Post('search')
  async searchDocuments(
    @Body() searchDto: SearchDocumentsDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.documentRetrievalService.searchDocuments(
      searchDto.question,
      request.user.id,
      searchDto.limit ?? 5,
    );
  }
}
