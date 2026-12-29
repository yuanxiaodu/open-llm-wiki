-- 0016_user_mcp_permission.sql：按用户的 MCP 接入权限（2026-12-29）。
--
-- 默认开放（与现状一致：人人可自助签发令牌）；管理员可在人员页按用户收回。
-- 收回期间：api_tokens.verify 拒（MCP 与 REST Bearer 共用这一道闸）、新签发 403；
-- 恢复后令牌复活（软语义，不删令牌行）。管理员恒 true，不受这一列约束。
-- 纯增量：旧代码忽略新列，可安全回滚代码。

ALTER TABLE users ADD COLUMN can_use_mcp INTEGER NOT NULL DEFAULT 1
    CHECK (can_use_mcp IN (0, 1));
