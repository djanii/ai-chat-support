import { Injectable, NotFoundException } from '@nestjs/common';
import type { Express } from 'express';
import 'multer';

import { unlink } from 'node:fs/promises';
import { DatabaseService } from '../database/database.service.js';

@Injectable()
export class DocumentsService {
  constructor(private readonly databaseService: DatabaseService) {}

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

  async findAllByUser(userId: string) {
    const result = await this.databaseService.query(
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
            ORDER BY created_at DESC
            `,
      [userId],
    );

    return result.rows;
  }

  async findById(id: string) {
    const result = await this.databaseService.query(
      `
      SELECT id, filename, storage_key, mime_type
      FROM documents
      WHERE id = $1
      `,
      [id],
    );

    if (result.rowCount === 0) {
      throw new NotFoundException('Document not found');
    }

    return result.rows[0];
  }
}
