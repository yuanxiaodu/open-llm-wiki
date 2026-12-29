-- 0019_user_llm_keys.sql：按用户的自定义模型 Key（OpenAI 兼容）。
--
-- 配置后该用户的模型调用（聊天/长文摄入/视觉/领域审核）走自己的 Key，不再受本站
-- token 额度限制（quota.check_entry bypass）；用量照记账本（审计不变式不破）。
-- 每用户一条（upsert 覆盖更新，可删除）。独立成表而不是 users 加列：
-- GET /api/members 的 SELECT * FROM users 不会把密钥带出去；HTTP 只回掩码
-- （llm_keys.public_view），全量 key 永不离库。
--
-- 纯增量：旧代码忽略新表，可安全回滚代码。

CREATE TABLE user_llm_keys (
    user_id    INTEGER PRIMARY KEY REFERENCES users(id),
    base_url   TEXT NOT NULL,
    api_key    TEXT NOT NULL,
    model      TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
