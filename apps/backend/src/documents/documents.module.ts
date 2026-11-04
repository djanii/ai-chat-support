import { Module } from '@nestjs/common';

import { DatabaseModule } from '../database/database.module.js';
import { DocumentsController } from './documents.controller.js';
import { DocumentsService } from './documents.service.js';
import { DocumentProcessingService } from './document-processing.service.js';
import { TextChunkingService } from './text-chunking.service.js';

@Module({
  imports: [DatabaseModule],
  controllers: [DocumentsController],
  providers: [DocumentsService, DocumentProcessingService, TextChunkingService],
})
export class DocumentsModule {}
