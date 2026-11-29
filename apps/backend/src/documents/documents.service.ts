import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadGatewayException,
  BadRequestException,
  HttpException,
  InternalServerErrorException,
  ServiceUnavailableException,
  Logger,
} from '@nestjs/common';
import 'multer';
import OpenAI from 'openai';

import { unlink, rename } from 'node:fs/promises';
import { resolve, relative, isAbsolute, sep, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database/database.service.js';
import { DocumentProcessingService } from './document-processing.service.js';
import { TextChunkingService } from './text-chunking.service.js';
import { EmbeddingsService } from '../embeddings/embeddings.service.js';
import { DocumentProcessingLimiter } from './document-processing-limiter.service.js';

@Injectable()
export class DocumentsService {
  private readonly logger = new Logger(DocumentsService.name);

  constructor(
    private readonly databaseService: DatabaseService,
    private readonly documentProcessingService: DocumentProcessingService,
    private readonly textChunkingService: TextChunkingService,
    private readonly embeddingsService: EmbeddingsService,
    private readonly documentProcessingLimiter: DocumentProcessingLimiter,
  ) {}

  private resolveUploadPath(storageKey: string): string {
    const uploadDirectory = resolve(process.cwd(), 'uploads');
    const absolutePath = resolve(process.cwd(), storageKey);
    const relativePath = relative(uploadDirectory, absolutePath);

    if (
      !relativePath ||
      relativePath === '..' ||
      relativePath.startsWith(`..${sep}`) ||
      isAbsolute(relativePath)
    ) {
      throw new BadRequestException('Invalid document storage path');
    }

    return absolutePath;
  }

  async create(userId: string, file: Express.Multer.File) {
    try {
      // Verify the user exists
      const userResult = await this.databaseService.query(
        'SELECT id FROM users WHERE id = $1',
        [userId],
      );

      if (userResult.rowCount === 0) {
        throw new NotFoundException('User not found');
      }

      // Save document metadata
      const result = await this.databaseService.query(
        `
        INSERT INTO documents (
          user_id,
          filename,
          storage_key,
          mime_type,
          file_size
        )
        VALUES ($1, $2, $3, $4, $5)
        RETURNING
          id,
          user_id,
          filename,
          mime_type,
          file_size,
          status,
          created_at
        `,
        [
          userId,
          file.originalname,
          `uploads/${file.filename}`,
          file.mimetype,
          file.size,
        ],
      );

      return result.rows[0];
    } catch (error) {
      // Avoid leaving an orphaned file if database insertion fails
      await unlink(file.path).catch(() => undefined);

      throw error;
    }
  }

  async findAllByUser(userId: string, page: number, limit: number) {
    const offset = (page - 1) * limit;

    const [documentsResult, countResult] = await Promise.all([
      this.databaseService.query(
        `
        SELECT
          id,
          filename,
          mime_type,
          file_size,
          status,
          created_at,
          processed_at
        FROM documents
        WHERE user_id = $1
        ORDER BY created_at DESC, id DESC
        LIMIT $2
        OFFSET $3
        `,
        [userId, limit, offset],
      ),

      this.databaseService.query(
        `
        SELECT COUNT(*)
        FROM documents
        WHERE user_id = $1
        `,
        [userId],
      ),
    ]);

    const total = Number(countResult.rows[0].count);
    const totalPages = Math.ceil(total / limit);

    return {
      data: documentsResult.rows,
      meta: {
        total,
        page,
        limit,
        totalPages,
      },
    };
  }

  async findById(id: string, userId: string) {
    const result = await this.databaseService.query(
      `
      SELECT id, filename, storage_key, mime_type, status
      FROM documents
      WHERE id = $1 AND user_id = $2
      `,
      [id, userId],
    );

    if (result.rowCount === 0) {
      throw new NotFoundException('Document not found');
    }

    return result.rows[0];
  }

  async deleteDocument(id: string, userId: string): Promise<void> {
    let originalPath: string | undefined;
    let temporaryPath: string | undefined;
    let fileRenamed = false;

    try {
      await this.databaseService.withTransaction(async (client) => {
        const result = await client.query(
          `
          SELECT storage_key, status
          FROM documents
          WHERE id = $1 AND user_id = $2
          FOR UPDATE
          `,
          [id, userId],
        );

        if (result.rowCount === 0) {
          throw new NotFoundException('Document not found');
        }

        const document = result.rows[0];

        if (document.status === 'processing') {
          throw new ConflictException(
            'Cannot delete a document while it is processing',
          );
        }

        originalPath = this.resolveUploadPath(document.storage_key);

        temporaryPath = resolve(
          dirname(originalPath),
          `.deleting-${randomUUID()}`,
        );

        try {
          await rename(originalPath, temporaryPath);
          fileRenamed = true;
        } catch (error) {
          // A missing physical file should not prevent database cleanup.
          if (
            !(error instanceof Error) ||
            !('code' in error) ||
            error.code !== 'ENOENT'
          ) {
            throw error;
          }
        }

        const deleteResult = await client.query(
          `
          DELETE FROM documents
          WHERE id = $1 AND user_id = $2
          `,
          [id, userId],
        );

        if (deleteResult.rowCount !== 1) {
          throw new NotFoundException('Document not found');
        }
      });
    } catch (error) {
      // Restore the original file if the database transaction fails.
      if (fileRenamed && originalPath && temporaryPath) {
        try {
          await rename(temporaryPath, originalPath);
        } catch (restoreError) {
          this.logger.error(
            `Failed to restore document file: ${originalPath}`,
            restoreError,
          );
        }
      }

      throw error;
    }

    // The database transaction committed successfully.
    if (fileRenamed && temporaryPath) {
      try {
        await unlink(temporaryPath);
      } catch (error) {
        this.logger.error(
          `Failed to permanently remove deleted document file: ${temporaryPath}`,
          error,
        );
      }
    }
  }

  async processDocument(id: string, userId: string) {
    await this.documentProcessingLimiter.acquire();

    try {
      // 1. Atomically claim the document for processing
      const claimResult = await this.databaseService.query(
        `
        UPDATE documents
        SET status = 'processing',
          error_message = NULL,
          updated_at = NOW()
        WHERE id = $1
          AND user_id = $2
          AND (
            status IN ('pending', 'failed')
            OR (
              status = 'processing'
              AND updated_at < NOW() - INTERVAL '15 minutes'
            )
          )
        RETURNING id, storage_key, mime_type
        `,
        [id, userId],
      );

      // 2. Handle documents that could not be claimed
      if (claimResult.rowCount === 0) {
        const document = await this.findById(id, userId);

        throw new ConflictException(
          `Document cannot be processed because its current status is '${document.status}'`,
        );
      }

      const document = claimResult.rows[0];

      try {
        // 3. Extract text from stored file
        const text = await this.documentProcessingService.extractText(
          document.storage_key,
          document.mime_type,
        );

        // 4. Split extracted text into token-based chunks
        const chunks = this.textChunkingService.chunkText(text);

        // 5. Generate embeddings for all chunks
        const embeddings = await this.embeddingsService.generateEmbeddings(
          chunks.map((chunk) => chunk.content),
        );

        if (embeddings.length !== chunks.length) {
          throw new Error('Embedding count does not match chunk count');
        }

        // 6. Replace chunks and mark the document as completed atomically
        await this.databaseService.withTransaction(async (client) => {
          await client.query(
            'DELETE FROM document_chunks WHERE document_id = $1',
            [id],
          );

          for (let i = 0; i < chunks.length; i++) {
            const chunk = chunks[i];
            const embedding = embeddings[i];

            await client.query(
              `
              INSERT INTO document_chunks (
                document_id,
                chunk_index,
                content,
                token_count,
                embedding
              )
              VALUES ($1, $2, $3, $4, $5::vector)
              `,
              [
                id,
                chunk.chunkIndex,
                chunk.content,
                chunk.tokenCount,
                `[${embedding.join(',')}]`,
              ],
            );
          }

          const completionResult = await client.query(
            `
            UPDATE documents
            SET status = 'completed',
              error_message = NULL,
              processed_at = NOW(),
              updated_at = NOW()
            WHERE id = $1
              AND user_id = $2
            `,
            [id, userId],
          );

          if (completionResult.rowCount !== 1) {
            throw new NotFoundException('Document not found');
          }
        });

        return {
          documentId: id,
          status: 'completed',
          chunksCreated: chunks.length,
        };
      } catch (error) {
        // 1. Preserve the original error for internal debugging
        const errorMessage =
          error instanceof Error ? error.message : 'Unknown processing error';

        // 2. Record the processing failure in the database
        try {
          await this.databaseService.query(
            `
            UPDATE documents
            SET status = 'failed',
              error_message = $2,
              updated_at = NOW()
            WHERE id = $1
              AND user_id = $3
            `,
            [id, errorMessage, userId],
          );
        } catch (recordingError) {
          this.logger.error(
            `Failed to mark document ${id} as failed`,
            recordingError instanceof Error
              ? recordingError.stack
              : String(recordingError),
          );
        }

        // 3. Translate OpenAI errors into safe HTTP responses
        if (error instanceof OpenAI.APIConnectionError) {
          throw new ServiceUnavailableException(
            'The embedding service is temporarily unavailable',
          );
        }

        if (error instanceof OpenAI.APIError) {
          if (
            error.status === 429 ||
            (error.status !== undefined && error.status >= 500)
          ) {
            throw new ServiceUnavailableException(
              'The embedding service is temporarily unavailable',
            );
          }

          throw new BadGatewayException(
            'The embedding service could not process the request',
          );
        }

        // 4. Preserve existing NestJS HTTP exceptions
        if (error instanceof HttpException) {
          throw error;
        }

        // 5. Unexpected errors remain internal server errors
        throw new InternalServerErrorException('Document processing failed');
      }
    } finally {
      this.documentProcessingLimiter.release();
    }
  }
}
