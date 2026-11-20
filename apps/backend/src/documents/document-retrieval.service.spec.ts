import { BadRequestException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DatabaseService } from '../database/database.service.js';
import { EmbeddingsService } from '../embeddings/embeddings.service.js';
import { DocumentRetrievalService } from './document-retrieval.service.js';

describe('DocumentRetrievalService', () => {
  let service: DocumentRetrievalService;

  let databaseService: {
    query: ReturnType<typeof vi.fn>;
  };

  let embeddingsService: {
    generateEmbeddings: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    databaseService = {
      query: vi.fn(),
    };

    embeddingsService = {
      generateEmbeddings: vi.fn(),
    };

    service = new DocumentRetrievalService(
      databaseService as unknown as DatabaseService,
      embeddingsService as unknown as EmbeddingsService,
    );
  });

  it('should reject an empty question', async () => {
    await expect(service.searchDocuments('    ', 'user-123')).rejects.toThrow(
      BadRequestException,
    );

    expect(embeddingsService.generateEmbeddings).not.toHaveBeenCalled();
    expect(databaseService.query).not.toHaveBeenCalled();
  });

  it('should reject an invalid retrieval limit', async () => {
    await expect(
      service.searchDocuments('How do I reset my password?', 'user-123', 21),
    ).rejects.toThrow(BadRequestException);

    expect(embeddingsService.generateEmbeddings).not.toHaveBeenCalled();
    expect(databaseService.query).not.toHaveBeenCalled();
  });

  it('should generate an embedding for the question', async () => {
    embeddingsService.generateEmbeddings.mockResolvedValue([
      Array(1536).fill(0.1),
    ]);

    databaseService.query.mockResolvedValue([]);

    await service.searchDocuments('How do I reset my password?', 'user-123');

    expect(embeddingsService.generateEmbeddings).toHaveBeenCalledWith([
      'How do I reset my password?',
    ]);
  });

  it('should query only documents belonging to the specified user', async () => {
    const expectedResults = [
      {
        id: 'chunk-123',
        content: 'To reset your password, visit the account settings.',
        chunk_index: 0,
        document_id: 'document-123',
        filename: 'guide.pdf',
        distance: 0.15,
      },
    ];

    embeddingsService.generateEmbeddings.mockResolvedValue([
      Array(1536).fill(0.1),
    ]);

    databaseService.query.mockResolvedValue({
      rows: expectedResults,
    });

    const result = await service.searchDocuments(
      'How do I reset my password?',
      'user-123',
    );

    expect(databaseService.query).toHaveBeenCalledWith(
      expect.stringContaining('d.user_id = $2'),
      [`[${Array(1536).fill(0.1).join(',')}]`, 'user-123', 5],
    );

    expect(result).toEqual(expectedResults);
  });

  it('should use a custom retrieval limit', async () => {
    embeddingsService.generateEmbeddings.mockResolvedValue([
      Array(1536).fill(0.1),
    ]);

    databaseService.query.mockResolvedValue({
      rows: [],
    });

    await service.searchDocuments(
      'How do I reset my password?',
      'user-123',
      10,
    );

    expect(databaseService.query).toHaveBeenCalledWith(expect.any(String), [
      `[${Array(1536).fill(0.1).join(',')}]`,
      'user-123',
      10,
    ]);
  });

  it('should reject an empty embedding response', async () => {
    embeddingsService.generateEmbeddings.mockResolvedValue([]);

    await expect(
      service.searchDocuments('How do I reset my password?', 'user-123'),
    ).rejects.toThrow('Failed to generate question embedding.');

    expect(databaseService.query).not.toHaveBeenCalled();
  });
});
