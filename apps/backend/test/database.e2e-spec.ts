import { ConfigService } from '@nestjs/config';
import { DatabaseService } from '../src/database/database.service.js';

describe('Database integration (e2e)', () => {
  let databaseService: DatabaseService;

  beforeAll(() => {
    const databaseUrl = process.env.DATABASE_URL;

    if (!databaseUrl) {
      throw new Error('DATABASE_URL is not configured');
    }

    // Prevent integration tests from touching the development database
    const parsedUrl = new URL(databaseUrl);

    if (parsedUrl.pathname !== '/ai_chat_support_test') {
      throw new Error('Integration tests must use the test database');
    }

    const configService = {
      getOrThrow: (key: string) => {
        const value = process.env[key];

        if (!value) {
          throw new Error(`${key} is not configured`);
        }

        return value;
      },
    } as ConfigService;

    databaseService = new DatabaseService(configService);
  });

  afterAll(async () => {
    await databaseService?.onModuleDestroy();
  });

  it('should insert, retrieve, and delete a user', async () => {
    const email = `integration-${crypto.randomUUID()}@example.com`;

    try {
      const insertResult = await databaseService.query(
        `INSERT INTO users (email, password_hash)
       VALUES ($1, $2)
       RETURNING id, email`,
        [email, 'test-password-hash'],
      );

      expect(insertResult.rowCount).toBe(1);
      expect(insertResult.rows[0].email).toBe(email);

      const userId = insertResult.rows[0].id;

      const selectResult = await databaseService.query(
        `
        SELECT id, email
        FROM users
        WHERE id = $1
        `,
        [userId],
      );

      expect(selectResult.rowCount).toBe(1);
      expect(selectResult.rows[0]).toEqual({
        id: userId,
        email,
      });
    } finally {
      await databaseService.query('DELETE FROM users WHERE email = $1', [
        email,
      ]);
    }
  });

  it('should roll back a transaction when an operation fails', async () => {
    const email = `rollback-${crypto.randomUUID()}@example.com`;

    await expect(
      databaseService.withTransaction(async (client) => {
        await client.query(
          `
            INSERT INTO users (email, password_hash)
            VALUES ($1, $2)
            `,
          [email, 'test-password-hash'],
        );

        throw new Error('Simulated transaction failure');
      }),
    ).rejects.toThrow('Simulated transaction failure');

    const result = await databaseService.query(
      'SELECT id FROM users WHERE email = $1',
      [email],
    );

    expect(result.rowCount).toBe(0);
  });

  it('should commit a transaction when all operations succeed', async () => {
    const email = `commit-${crypto.randomUUID()}@example.com`;

    try {
      await databaseService.withTransaction(async (client) => {
        await client.query(
          `
                INSERT INTO users (email, password_hash)
                VALUES ($1, $2)
                `,
          [email, 'test-password-hash'],
        );
      });

      const result = await databaseService.query(
        'SELECT id FROM users WHERE email = $1',
        [email],
      );

      expect(result.rowCount).toBe(1);
    } finally {
      await databaseService.query('DELETE FROM users WHERE email = $1', [
        email,
      ]);
    }
  });

  it('should reject a document referencing a non-existent user', async () => {
    const nonExistentUserId = crypto.randomUUID();

    await expect(
      databaseService.query(
        `
        INSERT INTO documents (
            user_id,
            filename,
            storage_key,
            mime_type,
            file_size
        )
        VALUES ($1, $2, $3, $4, $5)
        `,
        [
          nonExistentUserId,
          'test.pdf',
          'uploads/test.pdf',
          'application/pdf',
          1024,
        ],
      ),
    ).rejects.toMatchObject({
      code: '23503',
    });
  });

  it('should reject a document with an invalid file size', async () => {
    const email = `constraint-${crypto.randomUUID()}@example.com`;
    try {
      const userResult = await databaseService.query(
        `
        INSERT INTO users (email, password_hash)
        VALUES ($1, $2)
        RETURNING id
        `,
        [email, 'test-password-hash'],
      );

      const userId = userResult.rows[0].id;

      await expect(
        databaseService.query(
          `
        INSERT INTO documents (
            user_id,
            filename,
            storage_key,
            mime_type,
            file_size
        )
        VALUES ($1, $2, $3, $4, $5)
        `,
          [userId, 'test.pdf', 'uploads/test.pdf', 'application/pdf', 0],
        ),
      ).rejects.toMatchObject({
        code: '23514',
      });
    } finally {
      await databaseService.query('DELETE FROM users WHERE email = $1', [
        email,
      ]);
    }
  });

  it('should reject a document with an invalid status', async () => {
    const email = `status-${crypto.randomUUID()}@example.com`;

    try {
      const userResult = await databaseService.query(
        `
            INSERT INTO users (email, password_hash)
            VALUES ($1, $2)
            RETURNING id
        `,
        [email, 'test-password=-hash'],
      );

      const userId = userResult.rows[0].id;

      await expect(
        databaseService.query(
          `
            INSERT INTO documents (
                user_id,
                filename,
                storage_key,
                mime_type,
                file_size,
                status
            )
            VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            userId,
            'test.pdf',
            'uploads/test.pdf',
            'application/pdf',
            1024,
            'invalid-status',
          ],
        ),
      ).rejects.toMatchObject({
        code: '23514',
      });
    } finally {
      await databaseService.query('DELETE FROM users WHERE email = $1', [
        email,
      ]);
    }
  });

  it('should delete documents when their owner is deleted', async () => {
    const email = `cascade-${crypto.randomUUID()}@example.com`;

    try {
      const userResult = await databaseService.query(
        `
            INSERT INTO users (email, password_hash)
            VALUES ($1, $2)
            RETURNING id
            `,
        [email, 'test-password-hash'],
      );

      const userId = userResult.rows[0].id;

      const documentResult = await databaseService.query(
        `
            INSERT INTO documents (
                user_id,
                filename,
                storage_key,
                mime_type,
                file_size
            )
                VALUES ($1, $2, $3, $4, $5)
                RETURNING id, user_id
            `,
        [
          userId,
          'test-document.txt',
          'uploads/test-document.txt',
          'text/plain',
          100,
        ],
      );

      const documentId = documentResult.rows[0].id;

      expect(documentResult.rows[0].user_id).toBe(userId);

      // Delete the owner
      await databaseService.query('DELETE FROM users WHERE id = $1', [userId]);

      // The document should have been deleted automatically.
      const remainingDocuments = await databaseService.query(
        'SELECT id FROM documents WHERE id = $1',
        [documentId],
      );

      expect(remainingDocuments.rowCount).toBe(0);
    } finally {
      // Safety cleanup if the test fails before deleting the user.
      await databaseService.query('DELETE FROM users WHERE email = $1', [
        email,
      ]);
    }
  });

  it('should insert and retrieve a document chunk', async () => {
    const email = `chunk-${crypto.randomUUID()}@example.com`;

    try {
      const userResult = await databaseService.query(
        `
            INSERT INTO users (email, password_hash)
            VALUES ($1, $2)
            RETURNING id
            `,
        [email, 'test-password-hash'],
      );

      const userId = userResult.rows[0].id;

      const documentResult = await databaseService.query(
        `
            INSERT INTO documents (
                user_id,
                filename,
                storage_key,
                mime_type,
                file_size
            )
                VALUES ($1, $2, $3, $4, $5)
                RETURNING id, user_id
            `,
        [
          userId,
          'test-document.txt',
          'uploads/test-document.txt',
          'text/plain',
          100,
        ],
      );

      const documentId = documentResult.rows[0].id;

      const insertResult = await databaseService.query(
        `
        INSERT INTO document_chunks (
            document_id,
            chunk_index,
            content,
            token_count
        )  
        VALUES ($1, $2, $3, $4)
        RETURNING id, document_id, chunk_index, content, token_count
        `,
        [documentId, 0, 'This is a test document chunk.', 7],
      );

      expect(insertResult.rowCount).toBe(1);

      const chunkId = insertResult.rows[0].id;

      const selectResult = await databaseService.query(
        `
        SELECT id, document_id, chunk_index, content, token_count
        FROM document_chunks
        WHERE id = $1
        `,
        [chunkId],
      );

      expect(selectResult.rows[0]).toEqual({
        id: chunkId,
        document_id: documentId,
        chunk_index: 0,
        content: 'This is a test document chunk.',
        token_count: 7,
      });
    } finally {
      await databaseService.query('DELETE FROM users WHERE email = $1', [
        email,
      ]);
    }
  });

  it('should delete document chunks when their parent document is deleted', async () => {
    const email = `cascade-${crypto.randomUUID()}@example.com`;

    try {
      const userResult = await databaseService.query(
        `
            INSERT INTO users (email, password_hash)
            VALUES ($1, $2)
            RETURNING id
            `,
        [email, 'test-password-hash'],
      );

      const userId = userResult.rows[0].id;

      const documentResult = await databaseService.query(
        `
            INSERT INTO documents (
                user_id,
                filename,
                storage_key,
                mime_type,
                file_size
            )
                VALUES ($1, $2, $3, $4, $5)
                RETURNING id
            `,
        [userId, 'test.pdf', 'uploads/test.pdf', 'application/pdf', 1024],
      );

      const documentId = documentResult.rows[0].id;

      await databaseService.query(
        `
        INSERT INTO document_chunks (
            document_id,
            chunk_index,
            content,
            token_count
        )
        VALUES ($1, $2, $3, $4)
        `,
        [documentId, 0, 'Test chunk content.', 4],
      );

      await databaseService.query('DELETE FROM documents WHERE id = $1', [
        documentId,
      ]);

      const chunkResult = await databaseService.query(
        'SELECT id FROM document_chunks WHERE document_id = $1',
        [documentId],
      );

      expect(chunkResult.rowCount).toBe(0);
    } finally {
      await databaseService.query('DELETE FROM users WHERE email = $1', [
        email,
      ]);
    }
  });

  it('should reject duplicate chunk indexes within the same document', async () => {
    const email = `unique-${crypto.randomUUID()}@example.com`;

    try {
      const userResult = await databaseService.query(
        `
        INSERT INTO users (email, password_hash)
        VALUES ($1, $2)
        RETURNING id`,
        [email, 'test-password-hash'],
      );

      const userId = userResult.rows[0].id;

      const documentResult = await databaseService.query(
        `
        INSERT INTO documents (
            user_id,
            filename,
            storage_key,
            mime_type,
            file_size
        )
        VALUES ($1, $2, $3, $4, $5)
        RETURNING id
        `,
        [userId, 'test.pdf', 'uploads/test.pdf', 'application/pdf', 1024],
      );

      const documentId = documentResult.rows[0].id;

      await databaseService.query(
        `
        INSERT INTO document_chunks (
            document_id, chunk_index, content, token_count
        )
        VALUES ($1, $2, $3, $4)
        `,
        [documentId, 0, 'First chunk.', 2],
      );

      await expect(
        databaseService.query(
          `
            INSERT INTO document_chunks (
                document_id, 
                chunk_index, 
                content, 
                token_count
            )
            VALUES ($1, $2, $3, $4)
            `,
          [documentId, 0, 'Duplicate chunk.', 2],
        ),
      ).rejects.toMatchObject({
        code: '23505',
      });
    } finally {
      await databaseService.query('DELETE FROM users WHERE email = $1', [
        email,
      ]);
    }
  });

  it('should reject a document chunk with a negative index', async () => {
    const email = `index-${crypto.randomUUID()}@example.com`;

    try {
      const userResult = await databaseService.query(
        `
        INSERT INTO users (email, password_hash)
        VALUES ($1, $2)
        RETURNING id
        `,
        [email, 'test-password-hash'],
      );

      const documentResult = await databaseService.query(
        `
        INSERT INTO documents (
            user_id, 
            filename, 
            storage_key, 
            mime_type, 
            file_size
        )
        VALUES ($1, $2, $3, $4, $5)
        RETURNING id
        `,
        [
          userResult.rows[0].id,
          'test.pdf',
          'uploads/test.pdf',
          'application/pdf',
          1024,
        ],
      );

      await expect(
        databaseService.query(
          `
            INSERT INTO document_chunks (
                document_id,
                chunk_index, 
                content, 
                token_count
            )
            VALUES ($1, $2, $3, $4)
            `,
          [documentResult.rows[0].id, -1, 'Invalid chunk.', 2],
        ),
      ).rejects.toMatchObject({
        code: '23514',
      });
    } finally {
      await databaseService.query('DELETE FROM users WHERE email = $1', [
        email,
      ]);
    }
  });

  it('should reject a document chunk with an invalid token count', async () => {
    const email = `tokens-${crypto.randomUUID()}@example.com`;

    try {
      const userResult = await databaseService.query(
        `
        INSERT INTO users (email, password_hash)
        VALUES ($1, $2)
        RETURNING id
       `,
        [email, 'test-password-hash'],
      );

      const documentResult = await databaseService.query(
        `
        INSERT INTO documents (
            user_id, 
            filename, 
            storage_key, 
            mime_type, 
            file_size
        )
        VALUES ($1, $2, $3, $4, $5)
        RETURNING id
        `,
        [
          userResult.rows[0].id,
          'test.pdf',
          'uploads/test.pdf',
          'application/pdf',
          1024,
        ],
      );

      await expect(
        databaseService.query(
          `
            INSERT INTO document_chunks (
                document_id, 
                chunk_index, 
                content, 
                token_count
            )
            VALUES ($1, $2, $3, $4)
          `,
          [documentResult.rows[0].id, 0, 'Test chunk.', 0],
        ),
      ).rejects.toMatchObject({
        code: '23514',
      });
    } finally {
      await databaseService.query('DELETE FROM users WHERE email = $1', [
        email,
      ]);
    }
  });

  it('should allow a document chunk without a token count', async () => {
    const email = `null-tokens-${crypto.randomUUID()}@example.com`;

    try {
      const userResult = await databaseService.query(
        `
        INSERT INTO users (email, password_hash)
        VALUES ($1, $2)
        RETURNING id
        `,
        [email, 'test-password-hash'],
      );

      const documentResult = await databaseService.query(
        `
        INSERT INTO documents (
            user_id, 
            filename, 
            storage_key, 
            mime_type, 
            file_size
        )
        VALUES ($1, $2, $3, $4, $5)
        RETURNING id
        `,
        [
          userResult.rows[0].id,
          'test.pdf',
          'uploads/test.pdf',
          'application/pdf',
          1024,
        ],
      );

      const result = await databaseService.query(
        `
        INSERT INTO document_chunks (
            document_id, 
            chunk_index, 
            content, 
            token_count
        ) 
        VALUES ($1, $2, $3, $4)
        RETURNING token_count
        `,
        [documentResult.rows[0].id, 0, 'Test chunk.', null],
      );

      expect(result.rowCount).toBe(1);
      expect(result.rows[0].token_count).toBeNull();
    } finally {
      await databaseService.query('DELETE FROM users WHERE email = $1', [
        email,
      ]);
    }
  });
});
