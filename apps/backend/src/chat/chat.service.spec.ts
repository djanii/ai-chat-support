import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatService } from './chat.service.js';
import { DocumentRetrievalService } from '../documents/document-retrieval.service.js';
import { ChatGenerationService } from './chat-generation.service.js';

describe('ChatService', () => {
  let service: ChatService;

  let documentRetrievalService: {
    searchDocuments: ReturnType<typeof vi.fn>;
  };

  let chatGenerationService: {
    generateAnswer: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    documentRetrievalService = {
      searchDocuments: vi.fn(),
    };

    chatGenerationService = {
      generateAnswer: vi.fn(),
    };

    service = new ChatService(
      documentRetrievalService as unknown as DocumentRetrievalService,
      chatGenerationService as unknown as ChatGenerationService,
    );
  });

  it('should retrieve relevant chunks and generate an answer', async () => {
    documentRetrievalService.searchDocuments.mockResolvedValue([
      {
        id: 'chunk-123',
        document_id: 'document-123',
        filename: 'refund-policy.pdf',
        chunk_index: 2,
        content: 'Customers can request a refund within 30 days.',
        distance: 0.15,
      },
    ]);

    chatGenerationService.generateAnswer.mockResolvedValue({
      answer: 'Customers can request a refund within 30 days.',
      citations: ['S1', 'S999'],
    });

    const result = await service.ask('What is the refund policy?', 'user-123');

    expect(documentRetrievalService.searchDocuments).toHaveBeenCalledWith(
      'What is the refund policy?',
      'user-123',
      5,
    );

    expect(chatGenerationService.generateAnswer).toHaveBeenCalledWith(
      'What is the refund policy?',
      expect.stringContaining('[S1]'),
    );

    expect(result).toEqual({
      answer: 'Customers can request a refund within 30 days.',
      sources: [
        {
          documentId: 'document-123',
          filename: 'refund-policy.pdf',
          chunkIndex: 2,
        },
      ],
    });
  });

  it('should not generate an answer when no relevant chunks are found', async () => {
    documentRetrievalService.searchDocuments.mockResolvedValue([]);

    const result = await service.ask('What is the refund policy?', 'user-123');

    expect(result).toEqual({
      answer:
        'I could not find relevant information in your uploaded documents.',
      sources: [],
    });

    expect(chatGenerationService.generateAnswer).not.toHaveBeenCalled();
  });

  it('should include retrieved document content in the generation context', async () => {
    documentRetrievalService.searchDocuments.mockResolvedValue([
      {
        id: 'chunk-123',
        document_id: 'document-123',
        filename: 'refund-policy.pdf',
        chunk_index: 2,
        content: 'Customers can request a refund within 30 days.',
        distance: 0.15,
      },
      {
        id: 'chunk-456',
        document_id: 'document-456',
        filename: 'shipping-guide.pdf',
        chunk_index: 4,
        content: 'Standard shipping takes 3-5 business days.',
        distance: 0.2,
      },
    ]);

    chatGenerationService.generateAnswer.mockResolvedValue({
      answer: 'Answer',
      citations: ['S1', 'S2'],
    });

    await service.ask('What are the policies?', 'user-123');

    const context = chatGenerationService.generateAnswer.mock.calls[0][1];

    expect(context).toContain('[S1]');
    expect(context).toContain('[S2]');
    expect(context).toContain('refund-policy.pdf');
    expect(context).toContain('shipping-guide.pdf');
    expect(context).toContain('Customers can request a refund within 30 days.');
    expect(context).toContain('Standard shipping takes 3-5 business days.');
  });

  it('should remove duplicate citations from the sources', async () => {
    documentRetrievalService.searchDocuments.mockResolvedValue([
      {
        id: 'chunk-123',
        document_id: 'document-123',
        filename: 'refund-policy.pdf',
        chunk_index: 2,
        content: 'Refunds are available within 30 days.',
        distance: 0.15,
      },
    ]);

    chatGenerationService.generateAnswer.mockResolvedValue({
      answer: 'Refunds are available within 30 days.',
      citations: ['S1', 'S1'],
    });

    const result = await service.ask('What is the refund policy?', 'user-123');

    expect(result.sources).toHaveLength(1);
  });

  it('should return an answer without sources when context is insufficient', async () => {
    documentRetrievalService.searchDocuments.mockResolvedValue([
      {
        id: 'chunk-123',
        document_id: 'document-123',
        filename: 'shipping-guide.pdf',
        chunk_index: 0,
        content: 'Standard shipping takes 3-5 business days.',
        distance: 0.15,
      },
    ]);

    chatGenerationService.generateAnswer.mockResolvedValue({
      answer:
        'I could not find enough information in the provided reference material.',
      citations: [],
    });

    const result = await service.ask(
      'How much does shipping cost?',
      'user-123',
    );

    expect(result).toEqual({
      answer:
        'I could not find enough information in your uploaded documents to answer that question.',
      sources: [],
    });
  });

  it('should reject citations that do not correspond to retrieved chunks', async () => {
    documentRetrievalService.searchDocuments.mockResolvedValue([
      {
        id: 'chunk-123',
        document_id: 'document-123',
        filename: 'refund-policy.pdf',
        chunk_index: 0,
        content: 'Refunds are available within 30 days.',
        distance: 0.15,
      },
    ]);

    chatGenerationService.generateAnswer.mockResolvedValue({
      answer: 'The answer is 42.',
      citations: ['S999'],
    });

    const result = await service.ask('What is the answer?', 'user-123');

    expect(result.sources).toEqual([]);
  });

  it('should return insufficient information when no valid citations exist', async () => {
    documentRetrievalService.searchDocuments.mockResolvedValue([
      {
        id: 'chunk-123',
        document_id: 'document-123',
        filename: 'refund-policy.pdf',
        chunk_index: 0,
        content: 'Refunds are available within 30 days.',
        distance: 0.15,
      },
    ]);

    chatGenerationService.generateAnswer.mockResolvedValue({
      answer: 'The answer is 42.',
      citations: ['S999'],
    });

    const result = await service.ask('What is the answer?', 'user-123');

    expect(result).toEqual({
      answer:
        'I could not find enough information in your uploaded documents to answer that question.',
      sources: [],
    });
  });
});
