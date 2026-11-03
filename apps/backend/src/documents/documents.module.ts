import { Module } from '@nestjs/common';

import { DatabaseModule } from '../database/database.module.js';
import { DocumentsController } from '../documents/documents.controller.js';
import { DocumentsService } from './documents.service.js';
import { DocumentProcessingService } from './document-processing.service.js';

@Module({
  imports: [DatabaseModule],
  controllers: [DocumentsController],
  providers: [DocumentsService, DocumentProcessingService],
})
export class DocumentsModule {}
