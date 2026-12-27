# 配置

配置分两层：**可版本化的应用配置**放 `app.toml`，**秘密与部署运行时**放 `.env`。两者不合并，也不互相复制。

## app.toml（项目仓库，tracked）

`app.toml` 是应用/站点配置，不定义 wiki schema，也不包含密钥。

| 字段 | 说明 |
|---|---|
| `site.name` | 站名；`SITE_NAME` 环境变量可作部署级覆盖 |
| `site.description` | 一句话描述，`/api/site` 下发 |
| `ui.type_labels` | entity/concept/comparison/query 的中文名 |
| `agent.persona` | 智能体人设，拼在技能正文前 |
| `agent.rules` | 额外规则，拼在技能正文后 |
| `ingest.system_prompt` | 可选；长文摄入系统提示词，不写则用内置模板 |
| `ui.build_actions` / `ui.readonly_actions` | 对话空态动作卡（key/icon/title/example） |
| `plugins.enabled` | 启用的插件 id 列表，默认空 |
| `[plugins.<id>]` | 传给插件 `configure()` 的表 |
| `[mcp] server_name` | MCP 服务名：客户端配置键与工具前缀 `mcp__<name>__…`、接入指令标题都跟它走。默认 `wiki`；只允许字母/数字/_/-，≤64 位 |

`SCHEMA.md`、`index.md`、`log.md` 属于 wiki 仓库，跟页面一起跟踪（git 历史/备份）；`app.toml` 不生成、不覆盖它们。`SCHEMA.md` 缺失时，应用只补一份默认骨架。

多部署可以选择不同文件：

```bash
WIKI_CONFIG=app.toml            # 通用/测试
WIKI_CONFIG=app.pmwiki.toml     # PM_wiki 部署
```

## .env（ignored，秘密与部署运行时）

### 应用读取

| 变量 | 说明 |
|---|---|
| `SITE_NAME` | 可选部署级站名覆盖；正常留空，站名在 `app.toml` |
| `PUBLIC_BASE_URL` | 对外地址 |
| `DATA_DIR` | 运行数据（DB、uploads、extracted_text、backups）；默认 `./data` |
| `WIKI_DIR` | wiki 仓库路径；空则 `DATA_DIR/wiki`。可指向本地 Obsidian vault |
| `WIKI_CONFIG` | `app.toml` 路径；空则项目根 `app.toml` |
| `SESSION_SECRET` | 必填，会话签名 |
| `ADMIN_NAME` / `ADMIN_PHONE` / `ADMIN_PASSWORD` | seed 管理员 |
| `LLM_API_KEY` / `LLM_BASE_URL` / `LLM_MODEL` | OpenAI 兼容端点 |
| `LLM_THINKING` | DeepSeek thinking 开关，默认 disabled |
| `WIKI_READONLY` | 1（默认）浏览器只读；0 允许 `/api/wiki` 写路由 |
| `WIKI_AUTO_SYNC` | 1（默认）回合结束备份 push：把 wiki 提交推到 remote 作异地备份镜像；**不再 pull**（服务器 wiki 是唯一事实源）。0 关闭；无 remote 自动跳过 |
| `WIKI_REMOTE` / `WIKI_BRANCH` | 备份 push 的 remote/分支，默认 `origin` / `main` |
| `WIKI_MCP_INTERNAL_URL` | 服务端 agent 的 MCP 回环地址；默认 `http://127.0.0.1:${PORT:-8000}/mcp`，应用监听别处时显式设置（见 [MCP.md](MCP.md)） |
| `SENTRY_DSN` / `ENVIRONMENT` / `LOG_LEVEL` / `RELEASE` | 可观测性，可选 |

`DEEPSEEK_API_KEY` / `DEEPSEEK_BASE_URL` / `TEXT_MODEL` 仍可作为旧名别名。

### 部署/脚本读取（应用不读）

`WIKI_SERVER_*`、`WIKI_SSH_*`、`WIKI_OBSIDIAN_VAULT` 等只给 `deploy/` 或 fork 里的
部署/导入脚本用（`WIKI_OBSIDIAN_VAULT` 是 fork 导入脚本的本地 Obsidian 根目录，
例如书稿导入——书稿不是 wiki）。注意：

- `WIKI_DIR` 是应用直接读写的 vault（唯一事实源）。
- 本地 vault 双写同步已退役：`WIKI_LOCAL_VAULT` / `WIKI_SYNC_BRANCH` 等变量与
  `scripts/sync-local.sh` 已删除；本地 Obsidian 只作只读镜像（见 [OBSIDIAN.md](OBSIDIAN.md)）。

## 文件位置

```
DATA_DIR/
  db.sqlite3
  uploads/
  extracted_text/
  backups/
  wiki/            # 默认 WIKI_DIR；独立 git 仓库
```

`app.toml` 在项目仓库；`WIKI_DIR` 在项目仓库之外或 `data/`（已被 .gitignore 忽略）。
