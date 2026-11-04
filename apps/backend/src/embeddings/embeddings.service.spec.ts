import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigService } from '@nestjs/config';

import { EmbeddingsService } from './embeddings.service.js';

const { embeddingsCreate } = vi.hoisted(() => ({
  embeddingsCreate: vi.fn(),
}));

vi.mock('openai', () => ({
  default: class {
    embeddings = {
      create: embeddingsCreate,
    };
  },
}));

describe('EmbeddingsService', () => {
  let service: EmbeddingsService;

  const mockConfigService = {
    getOrThrow: vi.fn((key: string) => {
      const config: Record<string, string> = {
        OPENAI_API_KEY: 'test-api-key',
        OPENAI_EMBEDDING_MODEL: 'text-embedding-3-small',
      };

      return config[key];
    }),
  };

  beforeEach(() => {
    vi.clearAllMocks();

    service = new EmbeddingsService(
      mockConfigService as unknown as ConfigService,
    );
  });

  it('should generate an embeddings for multiple texts successfully', async () => {
    const mockEmbeddings = [
      [0.12, 0.45, 0.78],
      [0.23, 0.56, 0.89],
    ];

    embeddingsCreate.mockResolvedValue({
      data: [
        { index: 1, embedding: mockEmbeddings[1] },
        { index: 0, embedding: mockEmbeddings[0] },
      ],
    });

    const texts = ['First chunk', 'Second chunk'];

    const result = await service.generateEmbeddings(texts);

    expect(result).toEqual(mockEmbeddings);

    expect(embeddingsCreate).toHaveBeenCalledWith({
      model: 'text-embedding-3-small',
      input: texts,
    });
  });

  it('should propagate errors when the OpenAI API fails', async () => {
    const apiError = new Error('OpenAI API request failed');

    embeddingsCreate.mockRejectedValue(apiError);

    await expect(service.generateEmbeddings(['Hello world'])).rejects.toThrow(
      'OpenAI API request failed',
    );
  });

  it('should return an empty array when no texts are provided', async () => {
    const result = await service.generateEmbeddings([]);

    expect(result).toEqual([]);
    expect(embeddingsCreate).not.toHaveBeenCalled();
  });
});
