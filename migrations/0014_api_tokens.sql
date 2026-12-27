-- 0014_api_tokens.sql：MCP 接入令牌（2026-12-26 架构调整）。
--
-- 只保留服务器 wiki 后，外部客户端（本地 DSH / Claude / Cursor）统一经 /mcp
-- （streamable HTTP + Bearer）管理和使用 wiki。令牌绑定到 users 行：身份与权限
-- （role / can_build_wiki / 会话可见范围）与网页登录完全一致，判据仍只有 access 一处。
-- 库里只存 sha256（令牌本身是高熵随机串，无需 scrypt 一类慢哈希）；原文只在签发时
-- 返回一次。agent 回环用的 turn token 是 SESSION_SECRET 签名的短时效串，不落库。
--
-- 同批清理：本地 vault 双写架构退役（docs/plan/mcp-architecture.md），旧 outbox
-- 同步器的两张状态表不再有读写者，随本次迁移删除。

CREATE TABLE api_tokens (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    last_used_at TEXT,
    revoked_at TEXT
);

CREATE INDEX idx_api_tokens_user ON api_tokens(user_id, id);

-- MCP 委托任务复用会话机制（docs/plan/mcp-architecture.md）：每个 wiki_task 是一场
-- origin='mcp' 的会话，历史/事件/封口/修复轮/outcome 全走现成 runner。origin 让前端
-- 给任务会话打徽标，也让人一眼分清"网页对话"与"客户端委托"。
ALTER TABLE chat_sessions ADD COLUMN origin TEXT NOT NULL DEFAULT 'web';

DROP INDEX IF EXISTS idx_sync_runs_branch;
DROP TABLE IF EXISTS wiki_sync_runs;
DROP TABLE IF EXISTS wiki_sync_state;
