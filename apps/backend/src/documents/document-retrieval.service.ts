import { BadRequestException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { EmbeddingsService } from '../embeddings/embeddings.service.js';

export interface RetrievedChunk {
  id: string;
  content: string;
  chunk_index: number;
  document_id: string;
  filename: string;
  distance: number;
}

@Injectable()
export class DocumentRetrievalService {
  constructor(
    private readonly databaseService: DatabaseService,
    private readonly embeddingsService: EmbeddingsService,
  ) {}

  async searchDocuments(
    question: string,
    userId: string,
    limit: number = 5,
  ): Promise<RetrievedChunk[]> {
    if (!question.trim()) {
      throw new BadRequestException('Question cannot be empty.');
    }

    if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
      throw new BadRequestException(
        'Limit must be an integer between 1 and 20.',
      );
    }

    const embeddings = await this.embeddingsService.generateEmbeddings([
      question,
    ]);

    const [questionEmbedding] = embeddings;

    if (!questionEmbedding) {
      throw new BadRequestException('Failed to generate question embedding.');
    }

    if (
      questionEmbedding.length !== 1536 ||
      !questionEmbedding.every(Number.isFinite)
    ) {
      throw new BadRequestException('Invalid question embedding.');
    }

    const embeddingVector = `[${questionEmbedding.join(',')}]`;

    const result = await this.databaseService.query<RetrievedChunk>(
      `
      SELECT
        dc.id,
        dc.content,
        dc.chunk_index,
        d.id AS document_id,
        d.filename,
        dc.embedding <=> $1::vector AS distance
      FROM document_chunks dc
      INNER JOIN documents d
        ON d.id = dc.document_id
      WHERE d.user_id = $2
        AND dc.embedding IS NOT NULL
        AND d.status = 'completed'
      ORDER BY dc.embedding <=> $1::vector ASC, dc.id ASC
      LIMIT $3  
      `,
      [embeddingVector, userId, limit],
    );

    return result.rows;
  }
}
