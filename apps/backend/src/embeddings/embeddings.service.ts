import {
  Injectable,
  BadGatewayException,
  InternalServerErrorException,
  ServiceUnavailableException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';

@Injectable()
export class EmbeddingsService {
  private readonly openai: OpenAI;
  private readonly model: string;
  private readonly batchSize = 100;
  private readonly embeddingDimensions = 1536;

  constructor(private readonly configService: ConfigService) {
    this.openai = new OpenAI({
      apiKey: this.configService.getOrThrow<string>('OPENAI_API_KEY'),
    });

    this.model = this.configService.getOrThrow<string>(
      'OPENAI_EMBEDDING_MODEL',
    );
  }

  async generateEmbeddings(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) {
      return [];
    }

    const embeddings: number[][] = [];

    for (let start = 0; start < texts.length; start += this.batchSize) {
      const batch = texts.slice(start, start + this.batchSize);

      const response = await this.openai.embeddings
        .create({
          model: this.model,
          input: batch,
        })
        .catch((error: unknown) => {
          const status =
            typeof error === 'object' &&
            error !== null &&
            'status' in error &&
            typeof error.status === 'number'
              ? error.status
              : undefined;

          if (status === 429) {
            throw new HttpException(
              'The AI service is rate limited. Please try again later.',
              HttpStatus.TOO_MANY_REQUESTS,
            );
          }

          if (status === 401 || status === 403) {
            throw new InternalServerErrorException(
              'The AI service is not configured correctly.',
            );
          }

          if (status !== undefined && status >= 500) {
            throw new ServiceUnavailableException(
              'The AI service is temporarily unavailable. Please try again later.',
            );
          }

          if (
            error instanceof Error &&
            (error.name === 'APIConnectionError' ||
              error.name === 'APIConnectionTimeoutError')
          ) {
            throw new ServiceUnavailableException(
              'The AI service could not be reached. Please try again later.',
            );
          }

          throw new BadGatewayException(
            'The AI service could not process the request.',
          );
        });

      if (
        !Array.isArray(response.data) ||
        response.data.length !== batch.length
      ) {
        throw new BadGatewayException(
          'The AI service returned an invalid embedding response.',
        );
      }

      const sortedData = [...response.data].sort((a, b) => a.index - b.index);

      const hasValidIndexes = sortedData.every(
        (item, index) => item.index === index,
      );

      const batchEmbeddings = sortedData.map((item) => item.embedding);

      const hasValidVectors = batchEmbeddings.every(
        (embedding) =>
          Array.isArray(embedding) &&
          embedding.length === this.embeddingDimensions &&
          embedding.every(
            (value) => typeof value === 'number' && Number.isFinite(value),
          ),
      );

      if (!hasValidIndexes || !hasValidVectors) {
        throw new BadGatewayException(
          'The AI service returned an invalid embedding response.',
        );
      }

      embeddings.push(...batchEmbeddings);
    }

    return embeddings;
  }
}
