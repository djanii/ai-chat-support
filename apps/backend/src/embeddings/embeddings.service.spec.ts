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

  it('should generate an embedding successfully', async () => {
    const mockEmbedding = [0.12, 0.45, 0.78];

    embeddingsCreate.mockResolvedValue({
      data: [{ embedding: mockEmbedding }],
    });

    const result = await service.generateEmbedding('Hello world');

    expect(result).toEqual(mockEmbedding);

    expect(embeddingsCreate).toHaveBeenCalledWith({
      model: 'text-embedding-3-small',
      input: 'Hello world',
    });
  });

  it('should propagate errors when the OpenAI API fails', async () => {
    const apiError = new Error('OpenAI API request failed');

    embeddingsCreate.mockRejectedValue(apiError);

    await expect(service.generateEmbedding('Hello world')).rejects.toThrow(
      'OpenAI API request failed',
    );
  });
});
