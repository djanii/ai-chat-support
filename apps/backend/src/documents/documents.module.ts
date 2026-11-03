import { Module } from '@nestjs/common';

import { DatabaseModule } from '../database/database.module.js';
import { DocumentsController } from '../documents/documents.controller.js';
import { DocumentsService } from './documents.service.js';

@Module({
  imports: [DatabaseModule],
  controllers: [DocumentsController],
  providers: [DocumentsService],
})
export class DocumentsModule {}
