import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DocumentsModule } from '../documents/documents.module.js';
import { ChatController } from './chat.controller.js';
import { ChatService } from './chat.service.js';
import { ChatGenerationService } from './chat-generation.service.js';

@Module({
  imports: [AuthModule, DocumentsModule],
  controllers: [ChatController],
  providers: [ChatService, ChatGenerationService],
})
export class ChatModule {}
