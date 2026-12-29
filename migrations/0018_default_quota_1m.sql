-- 0018_default_quota_1m.sql：默认 token 额度 100M → 1M。
--
-- SQLite 不能原地改列默认值：重建表 → 搬数据 → 换名（与 0017 重建 token_usage 同一手法）。
-- 存量行里「恰好等于旧默认 100M」的按旧默认对待，随迁移降为 1M；NULL（管理员授予的
-- 无限）与显式授予的其它值原样保留。管理员恒无限由角色判，不受这一列约束。
--
-- 重建期间临时关外键：DROP/RENAME 不改写其它表对 users 的按名引用（foreign_keys=OFF
-- 时 RENAME 不会重写别表的 REFERENCES 子句，而没有任何表引用 users_new）；phone 的
-- UNIQUE 随表定义重建，users 没有别的索引/触发器。纯数据保留：逐列搬，id 不变。

PRAGMA foreign_keys=OFF;

CREATE TABLE users_new (
    id             INTEGER PRIMARY KEY,
    invite_id      INTEGER REFERENCES invites(id),
    name           TEXT    NOT NULL,
    phone          TEXT    NOT NULL UNIQUE,
    password_hash  TEXT    NOT NULL,
    role           TEXT    NOT NULL CHECK (role IN ('admin', 'member')),
    created_at     TEXT    NOT NULL,
    last_login_at  TEXT,
    deactivated_at TEXT,
    can_build_wiki INTEGER NOT NULL DEFAULT 1 CHECK (can_build_wiki IN (0, 1)),
    token_quota    INTEGER DEFAULT 1000000 CHECK (token_quota IS NULL OR token_quota >= 0),
    tokens_used    INTEGER NOT NULL DEFAULT 0 CHECK (tokens_used >= 0),
    can_use_mcp    INTEGER NOT NULL DEFAULT 1 CHECK (can_use_mcp IN (0, 1))
);

INSERT INTO users_new (id, invite_id, name, phone, password_hash, role, created_at,
                       last_login_at, deactivated_at, can_build_wiki, token_quota,
                       tokens_used, can_use_mcp)
    SELECT id, invite_id, name, phone, password_hash, role, created_at,
           last_login_at, deactivated_at, can_build_wiki,
           CASE WHEN token_quota = 100000000 THEN 1000000 ELSE token_quota END,
           tokens_used, can_use_mcp
    FROM users;

DROP TABLE users;

ALTER TABLE users_new RENAME TO users;

PRAGMA foreign_keys=ON;
