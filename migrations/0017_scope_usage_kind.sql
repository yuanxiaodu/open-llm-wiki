-- 0017_scope_usage_kind.sql：token_usage 账本接纳领域审核调用（kind='scope'）。
--
-- 领域相关性审核（2026-12-29）：摄入入口（网页/长文档/粘贴文字）的领域分类调用
-- 也要落账。网页与文字摄入记 kind='scope'（一笔一次调用）；长文档摄入的分类调用
-- 计入 job 的 metrics，随既有 kind='document_ingest' 一起落，不另开新 kind。
--
-- SQLite 不能原地改 CHECK 白名单：重建表 → 逐字搬数据 → 换名 → 补回索引。
-- 纯增量：旧行原样保留，旧代码写旧 kind 不受影响，可安全回滚代码。

CREATE TABLE token_usage_new (
    id             INTEGER PRIMARY KEY,
    user_id        INTEGER REFERENCES users(id),
    kind           TEXT    NOT NULL CHECK (kind IN ('chat', 'document_ingest', 'vision', 'reset', 'scope')),
    session_id     INTEGER,
    message_id     INTEGER,
    job_id         INTEGER,
    input_tokens   INTEGER NOT NULL DEFAULT 0,
    output_tokens  INTEGER NOT NULL DEFAULT 0,
    total_tokens   INTEGER NOT NULL,
    created_at     TEXT    NOT NULL
);

INSERT INTO token_usage_new (id, user_id, kind, session_id, message_id, job_id,
                             input_tokens, output_tokens, total_tokens, created_at)
    SELECT id, user_id, kind, session_id, message_id, job_id,
           input_tokens, output_tokens, total_tokens, created_at
    FROM token_usage;

DROP TABLE token_usage;

ALTER TABLE token_usage_new RENAME TO token_usage;

CREATE INDEX idx_token_usage_user ON token_usage(user_id, id);
