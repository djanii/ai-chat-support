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

const createEmbedding = (value: number) => Array(1536).fill(value);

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
    const mockEmbeddings = [createEmbedding(0.12), createEmbedding(0.23)];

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

  it('should split texts into batches of 100', async () => {
    embeddingsCreate.mockImplementation(
      async ({ input }: { input: string[] }) => ({
        data: input.map((_, index) => ({
          index,
          embedding: createEmbedding(index),
        })),
      }),
    );

    const texts = Array.from({ length: 250 }, (_, index) => `Chunk ${index}`);

    const result = await service.generateEmbeddings(texts);

    expect(embeddingsCreate).toHaveBeenCalledTimes(3);

    expect(embeddingsCreate).toHaveBeenNthCalledWith(1, {
      model: 'text-embedding-3-small',
      input: texts.slice(0, 100),
    });

    expect(embeddingsCreate).toHaveBeenNthCalledWith(2, {
      model: 'text-embedding-3-small',
      input: texts.slice(100, 200),
    });

    expect(embeddingsCreate).toHaveBeenNthCalledWith(3, {
      model: 'text-embedding-3-small',
      input: texts.slice(200, 250),
    });

    expect(result[0]).toEqual(createEmbedding(0));
    expect(result[100]).toEqual(createEmbedding(0));
    expect(result[200]).toEqual(createEmbedding(0));
  });

  it('should return 429 when OpenAI rate limits the request', async () => {
    embeddingsCreate.mockRejectedValue({ status: 429 });

    await expect(
      service.generateEmbeddings(['Hello world']),
    ).rejects.toMatchObject({
      status: 429,
    });
  });

  it('should return 500 when OpenAI authentication fails', async () => {
    embeddingsCreate.mockRejectedValue({ status: 401 });

    await expect(
      service.generateEmbeddings(['Hello world']),
    ).rejects.toMatchObject({
      status: 500,
    });
  });

  it('should return 503 when OpenAI has a server error', async () => {
    embeddingsCreate.mockRejectedValue({ status: 500 });

    await expect(
      service.generateEmbeddings(['Hello world']),
    ).rejects.toMatchObject({
      status: 503,
    });
  });

  it('should return 503 when OpenAI cannot be reached', async () => {
    embeddingsCreate.mockRejectedValue(
      Object.assign(new Error('Connection failed'), {
        name: 'APIConnectionError',
      }),
    );

    await expect(
      service.generateEmbeddings(['Hello world']),
    ).rejects.toMatchObject({
      status: 503,
    });
  });

  it('should return 502 for unexpected errors', async () => {
    embeddingsCreate.mockRejectedValue(new Error('Unexpected error'));

    await expect(
      service.generateEmbeddings(['Hello world']),
    ).rejects.toMatchObject({
      status: 502,
    });
  });

  it('should return an empty array when no texts are provided', async () => {
    const result = await service.generateEmbeddings([]);

    expect(result).toEqual([]);
    expect(embeddingsCreate).not.toHaveBeenCalled();
  });

  it('should reject a response with an incorrect number of embeddings', async () => {
    embeddingsCreate.mockResolvedValue({
      data: [{ index: 0, embedding: createEmbedding(0.12) }],
    });

    await expect(
      service.generateEmbeddings(['First chunk', 'Second chunk']),
    ).rejects.toMatchObject({ status: 502 });
  });

  it('should reject embeddings with incorrect dimensions', async () => {
    embeddingsCreate.mockResolvedValue({
      data: [{ index: 0, embedding: [0.12, 0.23, 0.34] }],
    });

    await expect(
      service.generateEmbeddings(['First chunk']),
    ).rejects.toMatchObject({ status: 502 });
  });

  it('should reject embeddings containing non-finite values', async () => {
    const invalidEmbedding = createEmbedding(0.12);
    invalidEmbedding[10] = Number.NaN;

    embeddingsCreate.mockResolvedValue({
      data: [{ index: 0, embedding: invalidEmbedding }],
    });

    await expect(
      service.generateEmbeddings(['First chunk']),
    ).rejects.toMatchObject({ status: 502 });
  });

  it('should reject embeddings with invalid response indexes', async () => {
    embeddingsCreate.mockResolvedValue({
      data: [
        { index: 0, embedding: createEmbedding(0.12) },
        { index: 0, embedding: createEmbedding(0.23) },
      ],
    });

    await expect(
      service.generateEmbeddings(['First chunk', 'Second chunk']),
    ).rejects.toMatchObject({ status: 502 });
  });
});
