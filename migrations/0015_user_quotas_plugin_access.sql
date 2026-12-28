-- 0015_user_quotas_plugin_access.sql：按用户 token 额度 + 按用户插件模块权限。
--
-- 额度（2026-12-28 委托人裁定）：终身累计，默认 100M token，管理员无限。
--   token_quota：NULL = 无限（管理员可授予成员）；管理员角色恒无限，不受这一列约束。
--   tokens_used：累计已用，恒等于 token_usage 账本 SUM(total_tokens)（清零走负调整行）。
--   token_usage：审计账本。kind='chat' 一轮智能体跑（含 MCP 委托/收尾/修复轮）、
--   'document_ingest' 一个长文摄入 job、'vision' 一次附件解析里的视觉调用合计、
--   'reset' 管理员清零的负调整。user_id 可空 = 系统/脚本（actor_id 为空的 job）。
--
-- 插件权限：拒绝列表模型——无行 = 全部已启用插件可见可用（默认开放，书稿默认全员可见）；
-- 管理员恒有全部模块。判据只在 app/services/access.py 一处；HTTP 闸在核心挂载点注入
-- （app/routers/api/__init__.py），插件自身代码不改。
--
-- 迁移是纯增量：老库所有用户自动得到 100M/0，旧代码忽略新列/新表，可安全回滚代码。

ALTER TABLE users ADD COLUMN token_quota INTEGER DEFAULT 100000000
    CHECK (token_quota IS NULL OR token_quota >= 0);

ALTER TABLE users ADD COLUMN tokens_used INTEGER NOT NULL DEFAULT 0
    CHECK (tokens_used >= 0);

CREATE TABLE token_usage (
    id             INTEGER PRIMARY KEY,
    user_id        INTEGER REFERENCES users(id),
    kind           TEXT    NOT NULL CHECK (kind IN ('chat', 'document_ingest', 'vision', 'reset')),
    session_id     INTEGER,
    message_id     INTEGER,
    job_id         INTEGER,
    input_tokens   INTEGER NOT NULL DEFAULT 0,
    output_tokens  INTEGER NOT NULL DEFAULT 0,
    total_tokens   INTEGER NOT NULL,
    created_at     TEXT    NOT NULL
);

CREATE INDEX idx_token_usage_user ON token_usage(user_id, id);

CREATE TABLE user_plugin_denials (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    plugin_id  TEXT    NOT NULL,
    created_at TEXT    NOT NULL,
    created_by INTEGER REFERENCES users(id),
    PRIMARY KEY (user_id, plugin_id)
);
