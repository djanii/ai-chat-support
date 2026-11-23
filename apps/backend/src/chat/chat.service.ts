import { Injectable } from '@nestjs/common';
import { DocumentRetrievalService } from '../documents/document-retrieval.service.js';
import { ChatGenerationService } from './chat-generation.service.js';

@Injectable()
export class ChatService {
  constructor(
    private readonly documentRetrievalService: DocumentRetrievalService,
    private readonly chatGenerationService: ChatGenerationService,
  ) {}

  async ask(question: string, userId: string): Promise<string> {
    const relevantChunks = await this.documentRetrievalService.searchDocuments(
      question,
      userId,
      5,
    );

    if (relevantChunks.length === 0) {
      return 'I could not find relevant information in your uploaded documents.';
    }

    const context = relevantChunks
      .map(
        (chunk, index) => `
    [S${index + 1}]
    Document: ${chunk.filename}
    Chunk: ${chunk.chunk_index}

    Content:
    ${chunk.content}
    `,
      )
      .join('\n\n');

    const answer = await this.chatGenerationService.generateAnswer(
      question,
      context,
    );

    return answer;
  }
}
