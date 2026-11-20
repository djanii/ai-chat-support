import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DocumentsController } from './documents.controller.js';
import { DocumentsService } from './documents.service.js';
import { DocumentProcessingService } from './document-processing.service.js';
import { DocumentRetrievalService } from './document-retrieval.service.js';
import type { AuthenticatedRequest } from '../auth/interfaces/authenticated-request.interface.js';
import type { SearchDocumentsDto } from '../auth/dto/search-documents.dto.js';

describe('DocumentsController', () => {
  let controller: DocumentsController;

  const userId = 'e472b095-f41b-449c-86c9-74583eeb4e37';

  let documentsService: Record<string, ReturnType<typeof vi.fn>>;
  let documentProcessingService: Record<string, ReturnType<typeof vi.fn>>;
  let documentRetrievalService: {
    searchDocuments: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    documentsService = {
      create: vi.fn(),
      processDocument: vi.fn(),
      findAllByUser: vi.fn(),
      findAllById: vi.fn(),
    };

    documentProcessingService = {
      validateFile: vi.fn(),
      extractText: vi.fn(),
    };

    documentRetrievalService = {
      searchDocuments: vi.fn(),
    };

    controller = new DocumentsController(
      documentsService as unknown as DocumentsService,
      documentProcessingService as unknown as DocumentProcessingService,
      documentRetrievalService as unknown as DocumentRetrievalService,
    );
  });

  it('should search documents using the authenticated user and default limit', async () => {
    const searchDto: SearchDocumentsDto = {
      question: 'How do I reset my password?',
    };

    const request = {
      user: {
        id: userId,
      },
    } as AuthenticatedRequest;

    const expectedResults = [
      {
        id: 'chunk-123',
        content: 'Visit account settings to reset your password',
        chunk_index: 0,
        document_id: 'document-123',
        filename: 'guide.pdf',
        distance: 0.15,
      },
    ];

    documentRetrievalService.searchDocuments.mockResolvedValue(expectedResults);

    const result = await controller.searchDocuments(searchDto, request);

    expect(documentRetrievalService.searchDocuments).toHaveBeenCalledWith(
      searchDto.question,
      userId,
      5,
    );

    expect(result).toEqual(expectedResults);
  });

  it('should use a custom search limit', async () => {
    const searchDto: SearchDocumentsDto = {
      question: 'How do I reset my password?',
      limit: 10,
    };

    const request = {
      user: {
        id: userId,
      },
    } as AuthenticatedRequest;

    documentRetrievalService.searchDocuments.mockResolvedValue([]);

    await controller.searchDocuments(searchDto, request);

    expect(documentRetrievalService.searchDocuments).toHaveBeenCalledWith(
      searchDto.question,
      userId,
      10,
    );
  });

  it('should use the authenticated user ID instead of a user ID from the request body', async () => {
    const searchDto = {
      question: 'How do I reset my password?',
      userId: 'another-user-id',
    } as SearchDocumentsDto;

    const request = {
      user: {
        id: userId,
      },
    } as AuthenticatedRequest;

    documentRetrievalService.searchDocuments.mockResolvedValue([]);

    await controller.searchDocuments(searchDto, request);

    expect(documentRetrievalService.searchDocuments).toHaveBeenCalledWith(
      searchDto.question,
      userId,
      5,
    );
  });
});
