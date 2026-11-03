
-- Enable UUID generation and vector support
CREATE EXTENSION IF NOT EXISTS vector;


-- 1. USERS
CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    email VARCHAR(255) NOT NULL,
    password_hash TEXT NOT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Make email uniqueness case-insensitive
CREATE UNIQUE INDEX users_email_unique_idx
ON users (LOWER(email));


-- 2. DOCUMENTS
CREATE TABLE documents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    user_id UUID NOT NULL,

    filename VARCHAR(255) NOT NULL,
    storage_key TEXT NOT NULL,
    mime_type VARCHAR(100) NOT NULL,
    file_size BIGINT NOT NULL,

    status VARCHAR(20) NOT NULL DEFAULT 'pending',
    error_message TEXT,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processed_at TIMESTAMPTZ,

    CONSTRAINT fk_documents_user
        FOREIGN KEY (user_id)
        REFERENCES users(id)
        ON DELETE CASCADE,

    CONSTRAINT documents_status_check
        CHECK (status IN ('pending', 'processing', 'completed', 'failed')),

    CONSTRAINT documents_file_size_check
        CHECK (file_size > 0)
);

CREATE INDEX documents_user_id_idx
ON documents (user_id);

CREATE INDEX documents_user_created_idx
ON documents (user_id, created_at DESC);


-- 3. DOCUMENT CHUNKS
CREATE TABLE document_chunks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    document_id UUID NOT NULL,

    chunk_index INTEGER NOT NULL,
    content TEXT NOT NULL,
    token_count INTEGER,

    embedding VECTOR(1536),

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT fk_chunks_document
        FOREIGN KEY (document_id)
        REFERENCES documents(id)
        ON DELETE CASCADE,

    CONSTRAINT document_chunks_index_unique
        UNIQUE (document_id, chunk_index),

    CONSTRAINT document_chunks_index_check
        CHECK (chunk_index >= 0),

    CONSTRAINT document_chunks_token_count_check
        CHECK (token_count IS NULL OR token_count > 0)
);

CREATE INDEX document_chunks_document_id_idx
ON document_chunks (document_id);
