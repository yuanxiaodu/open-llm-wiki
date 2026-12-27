# 版本与备份

服务器 `data/wiki` 是**唯一事实源**。Git 提交历史完整保留：它是页面版本号与乐观锁的
基础；配置了 remote 时，每个 agent 回合结束自动 `git push`，语义是**纯异地备份**。
**不再有 pull**——本地 vault 双写架构已于 2026-12-26 退役（见文末）。

外部客户端（DSH / Claude / Cursor）经 MCP 读库、触发摄入、委托知识工作，不直接写页；
接入见 [MCP.md](MCP.md)。

## 版本（照旧）

- store 每次写页把页面 + `index.md` + `log.md` 放进同一次 commit；版本号就是该提交。
- `edit_page` / `delete_page` 必带 `base_commit`（`read` 给出的现行版本号）；有人先改过
  就退回，重 read 再改，杜绝静默覆盖。
- `SCHEMA.md` / `index.md` / `log.md` 跟页面一起跟踪（git 历史/备份）；`app.toml`
  不生成、不覆盖 `SCHEMA.md`。
- `log.md` 是追加式文件；`.gitattributes` 保留 `merge=union`。
- 页面契约见 [NATIVE_WIKI.md](NATIVE_WIKI.md)。

## 备份 push

- 每个 agent 回合结束（网页对话与 MCP 委托任务都一样），把这一轮的提交 push 到
  remote 作异地备份镜像：`WIKI_REMOTE`（默认 `origin`）、`WIKI_BRANCH`（默认 `main`）。
- `WIKI_AUTO_SYNC=1`（默认）开启；`=0` 整体关闭。没有 remote 的单机 vault / 测试自动跳过。
- **push 被拒不自动 pull 合并**：单写者下远端领先属于异常（例如退役的本地 vault 残留
  提交），只报告、让人核对远端后再处理；永不 force push。
- 备份不是同步通道：别往镜像写东西指望服务器拉回来——服务器从不 pull。

手动命令（服务器上）：

```bash
python -m app.cli git-push --json     # 手动备份 push
python -m app.cli git-status --json   # 只读：fetch + ahead/behind/dirty/rebase
```

单写者下 `behind > 0` 是异常信号，与「push 被拒」同样处理：人工核对，不自动合并。

## 本地备份档

```bash
python -m app.cli backup --keep 14
```

db / uploads / extracted_text / wiki 四份档；wiki 档含整棵 `.git` 历史，恢复是
`tar -xzf data/backups/wiki-*.tar.gz -C data/`（恢复出来是带版本的仓库，不是一堆 md）。

## 本地 Obsidian（可选只读镜像）

`git clone` 后**只 pull 不 push**，供本地阅读；写入一律经 MCP / 网页。
见 [OBSIDIAN.md](OBSIDIAN.md)。

## 已退役的双写架构

2026-12-26 之前是「本地 vault + 服务器 wiki」双写：`scripts/sync-local.sh`、
`app.cli sync` / `git-pull`、`POST /api/wiki/sync`、
前端「同步 wiki」按钮、回合开始/启动时的 `git pull` 均已删除（fork 自己的
非 wiki 导入脚本不受影响）。决策与拓扑见
[plan/mcp-architecture.md](plan/mcp-architecture.md)。
