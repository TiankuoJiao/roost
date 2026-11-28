CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS roost_entities (
    kind TEXT NOT NULL,
    id TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    data JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (kind, id),
    UNIQUE (kind, id, owner_id),
    CHECK (jsonb_typeof(data) = 'object'),
    CHECK (data->>'id' = id AND data->>'ownerId' = owner_id)
);
CREATE INDEX IF NOT EXISTS roost_entities_owner_kind_created
    ON roost_entities(owner_id, kind, created_at, id);
CREATE INDEX IF NOT EXISTS roost_entities_task_status
    ON roost_entities(owner_id, (data->>'status')) WHERE kind='task';
CREATE INDEX IF NOT EXISTS roost_entities_room
    ON roost_entities(owner_id, kind, (data->>'roomId'), created_at);
CREATE INDEX IF NOT EXISTS roost_entities_memory_day
    ON roost_entities(owner_id, (data->>'day'), (data->>'agentId')) WHERE kind='memory';

CREATE TABLE IF NOT EXISTS roost_memory_vectors (
    kind TEXT NOT NULL DEFAULT 'memory' CHECK (kind='memory'),
    memory_id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    agent_id TEXT,
    model TEXT NOT NULL,
    dimensions INTEGER NOT NULL CHECK (dimensions > 0 AND dimensions <= 16000),
    embedding VECTOR NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    FOREIGN KEY (kind, memory_id, owner_id)
        REFERENCES roost_entities(kind, id, owner_id) ON DELETE CASCADE,
    CHECK (vector_dims(embedding) = dimensions)
);
CREATE INDEX IF NOT EXISTS roost_memory_vectors_owner_model
    ON roost_memory_vectors(owner_id, model, dimensions);
-- The default 1536-dimension embedding model gets a real approximate vector index.
-- Other model dimensions use the same pgvector cosine operator with an exact scan.
CREATE INDEX IF NOT EXISTS roost_memory_vectors_1536_hnsw
    ON roost_memory_vectors USING hnsw ((embedding::vector(1536)) vector_cosine_ops)
    WHERE dimensions=1536;

CREATE TABLE IF NOT EXISTS roost_schema_version (
    version INTEGER PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO roost_schema_version(version) VALUES (1) ON CONFLICT DO NOTHING;
