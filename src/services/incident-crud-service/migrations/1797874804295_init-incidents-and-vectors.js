exports.up = (pgm) => {
    // 1. Enable pgvector extension for Phase 3 RAG
    pgm.createExtension('vector', { ifNotExists: true });

    // 2. Idempotency Keys table (replaces Day 1 in-memory Map)
    pgm.createTable('idempotency_keys', {
        key: { type: 'uuid', primaryKey: true },
        response_code: { type: 'integer', notNull: true },
        response_body: { type: 'jsonb', notNull: true },
        created_at: { type: 'timestamptz', default: pgm.func('current_timestamp'), notNull: true },
    });

    // 3. Incidents table with strict constraints
    pgm.createTable('incidents', {
        id: { type: 'uuid', primaryKey: true, default: pgm.func('gen_random_uuid()') },
        incident_code: { type: 'varchar(20)', unique: true, notNull: true },
        title: { type: 'varchar(120)', notNull: true },
        description: { type: 'text', notNull: true },
        severity: { type: 'varchar(10)', notNull: true },
        service_name: { type: 'varchar(80)', notNull: true },
        status: { type: 'varchar(20)', default: 'OPEN', notNull: true },
        created_at: { type: 'timestamptz', default: pgm.func('current_timestamp'), notNull: true },
        updated_at: { type: 'timestamptz', default: pgm.func('current_timestamp'), notNull: true },
    });

    // Composite B-Tree Index for fast filtering & cursor pagination
    pgm.createIndex('incidents', ['status', 'severity', 'created_at']);

    // 4. Runbook Chunks table (Hybrid Search: Lexical tsvector + Dense pgvector)
    pgm.createTable('runbook_chunks', {
        id: { type: 'uuid', primaryKey: true, default: pgm.func('gen_random_uuid()') },
        service_name: { type: 'varchar(80)', notNull: true },
        source_doc: { type: 'varchar(255)', notNull: true },
        content: { type: 'text', notNull: true },
        embedding: { type: 'vector(1536)' }, // Ready for OpenAI/Gemini embeddings
        created_at: { type: 'timestamptz', default: pgm.func('current_timestamp'), notNull: true },
    });

    // HNSW Vector Index for fast Cosine Similarity search
    pgm.sql('CREATE INDEX idx_runbook_embedding ON runbook_chunks USING hnsw (embedding vector_cosine_ops);');
};

exports.down = (pgm) => {
    pgm.dropTable('runbook_chunks');
    pgm.dropTable('incidents');
    pgm.dropTable('idempotency_keys');
};
