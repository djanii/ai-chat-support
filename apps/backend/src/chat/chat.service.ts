import { Injectable } from '@nestjs/common';
import { DocumentRetrievalService } from '../documents/document-retrieval.service.js';
import { ChatGenerationService } from './chat-generation.service.js';

interface ChatSource {
  documentId: string;
  filename: string;
  chunkIndex: number;
}

export interface ChatResponse {
  answer: string;
  sources: ChatSource[];
}

@Injectable()
export class ChatService {
  constructor(
    private readonly documentRetrievalService: DocumentRetrievalService,
    private readonly chatGenerationService: ChatGenerationService,
  ) {}

  async ask(question: string, userId: string): Promise<ChatResponse> {
    const relevantChunks = await this.documentRetrievalService.searchDocuments(
      question,
      userId,
      5,
    );

    if (relevantChunks.length === 0) {
      return {
        answer:
          'I could not find relevant information in your uploaded documents.',
        sources: [],
      };
    }

    const sourceMap = new Map(
      relevantChunks.map((chunk, index) => [`S${index + 1}`, chunk]),
    );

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

    const generatedAnswer = await this.chatGenerationService.generateAnswer(
      question,
      context,
    );

    const uniqueCitations = [...new Set(generatedAnswer.citations)];

    const sources = uniqueCitations
      .filter((citation) => sourceMap.has(citation))
      .map((citation) => {
        const chunk = sourceMap.get(citation)!;

        return {
          documentId: chunk.document_id,
          filename: chunk.filename,
          chunkIndex: chunk.chunk_index,
        };
      });

    if (sources.length === 0) {
      return {
        answer:
          'I could not find enough information in your uploaded documents to answer that question.',
        sources: [],
      };
    }

    return {
      answer: generatedAnswer.answer,
      sources,
    };
  }
}
