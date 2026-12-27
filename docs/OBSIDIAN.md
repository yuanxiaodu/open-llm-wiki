# 本地 Obsidian 与 wiki 仓库

wiki 仓库就是普通 Markdown + Git，可以直接用 Obsidian 打开。它与项目仓库是**两个不同的 Git 仓库**。

## 目录结构

```
WIKI_DIR/
  SCHEMA.md        # wiki 自己的 schema；跟踪（git 历史/备份）
  index.md         # 目录；跟踪（git 历史/备份）
  log.md           # 追加式行动日志；跟踪，merge=union
  raw/
    articles/
    papers/
    transcripts/
    assets/
  entities/
  concepts/
  comparisons/
  queries/
```

## 方式一：应用直接读写 Obsidian vault

适合单机/本地开发：

```dotenv
WIKI_DIR=$HOME/Documents/Knowledge/my-wiki
WIKI_CONFIG=./app.toml
```

应用启动时会在该目录幂等执行 `git init`（如果还不是仓库），只在缺失时补 `SCHEMA.md`/`index.md`/`log.md`，之后每次写页都在这个仓库提交。Obsidian 里看到的改动与应用的提交是同一份历史。

注意：`WIKI_DIR` 指向的仓库不会被项目仓库跟踪；升级项目代码（`git pull` / `git merge`）不会动它。

## 方式二：本地 Obsidian 只读镜像（可选，多机部署）

服务器 `data/wiki` 是唯一事实源；本地 clone 只是供阅读/检索/图谱的**只读镜像**：

```bash
git clone <wiki 仓库 remote> ~/Documents/Knowledge/my-wiki
cd ~/Documents/Knowledge/my-wiki && git pull    # 只 pull，不 push
```

- 用 Obsidian 打开该 clone 阅读；**不要编辑后 push**——服务器从不 pull，本地提交进不了
  事实源，反而会让服务器的备份 push 被拒（远端领先属于异常，需人工处理）。
- 写入一律经 MCP（`wiki_task` 委托服务端 agent）或网页对话，见 [MCP.md](MCP.md)。
- 服务端备份：回合结束自动 push 到 remote；手动 `python -m app.cli git-push` /
  `git-status`（只读 ahead/behind/dirty），见 [SYNC.md](SYNC.md)。

旧的「本地 clone 编辑再发布」双写同步（`scripts/sync-local.sh` 等）已退役，
见 [plan/mcp-architecture.md](plan/mcp-architecture.md)。

## 本地 vault 的 .gitignore

建议：

```gitignore
.DS_Store
*.pdf
*.docx
*.pptx
*.xlsx
*.png
```

`SCHEMA.md` / `index.md` / `log.md` 都跟踪：它们是 wiki 的一部分，不是服务端生成物。
`raw/` 里的 Markdown 来源默认也跟踪；大文件按需换 LFS 或单独 rsync。

## 与项目仓库的边界

- 项目仓库：`app/`、`web/`、`app.toml`、`deploy/`、`docs/`、`plugins/`。
- wiki 仓库：页面、`SCHEMA.md`、`index.md`、`log.md`、`raw/`。
- 不要把 wiki 页面提交进项目仓库；不要把项目代码提交进 wiki 仓库。
- 备份、remote、升级分别处理：项目仓库 `git pull`，wiki 仓库用应用备份/`git` 历史。
