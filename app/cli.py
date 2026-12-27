from __future__ import annotations

import argparse
import json
import secrets
import shutil
import sqlite3
import sys
from datetime import datetime, timezone

from .config import settings
from .db import connect, init_db, utcnow
from .services import git_sync
from .services.auth import (
    create_reset_invite,
    hash_password,
    normalize_phone,
)
from .wiki import repo, store


def _ensure_wiki(conn: sqlite3.Connection, actor: str) -> None:
    """建 data/wiki 这个 git 仓库，并把它初始化成 Hermes 物理 vault（计划 §1/§7）。

    建目录、SCHEMA.md/index.md/log.md、旧布局幂等迁移，全在 store.ensure_vault 里
    （它内部先迁移再补特殊文件，最后用一次 commit 落盘）。cli 不再自己 shell out 到 git：
    那条路绕开了 repo 钉死的 GIT_DIR/GIT_WORK_TREE 与显式 utf-8。
    SCHEMA.md 属于 wiki 仓库（见 app/wiki_config.py 的应用配置说明）；本命令只负责把 vault 备好。
    幂等：vault 已是新布局时 ensure_vault 一个文件都不动、也不产生提交。
    """
    fresh = not (settings.wiki_dir / ".git").exists()
    try:
        repo.ensure_repo()
    except repo.GitError as exc:
        sys.exit(f"data/wiki 的版本库没建起来：{exc}")
    if fresh:
        print(f"wiki 仓库已建：{settings.wiki_dir}")
    try:
        result = store.ensure_vault(conn)
    except store.StoreError as exc:
        sys.exit(f"wiki vault 没初始化成：{exc}")
    if result["changed"]:
        print(f"LLM-Wiki vault 已就绪（本次写入：{'、'.join(result['changed'])}）")
    else:
        print("LLM-Wiki vault 已就绪（已经是新布局，没有改动）")


def seed(args: argparse.Namespace) -> None:
    init_db()
    conn = connect()
    try:
        phone = normalize_phone(args.admin_phone or settings.admin_phone)
        password = args.admin_password or settings.admin_password
        if phone is None or not password:
            sys.exit("缺管理员的手机号或密码。用 --admin-phone / --admin-password 传，或写进 .env")
        name = args.admin_name or settings.admin_name
        existing = conn.execute("SELECT id FROM users WHERE phone = ?", (phone,)).fetchone()
        if existing is None:
            conn.execute(
                "INSERT INTO users (name, phone, password_hash, role, created_at, last_login_at)"
                " VALUES (?, ?, ?, 'admin', ?, ?)",
                (name, phone, hash_password(password), utcnow(), utcnow()),
            )
            print(f"管理员账号已建：手机号={phone}")
        else:
            print(f"管理员账号已存在（id={existing['id']}），跳过")
        conn.commit()
        # vault 的初始化（迁移 + SCHEMA/index/log）与账号写在同一轮 seed 里。
        _ensure_wiki(conn, name)
        conn.commit()
    finally:
        conn.close()


def set_admin(args: argparse.Namespace) -> None:
    """把某个手机号设为管理员；没注册就现场建号。

    已存在：只改 role（停用的一并恢复，管理员不能是停用态），不动密码。
    不存在：有 --password 就建；没有就随机密码建号，并打印一次性重设链接，让本人自己设密码。
    这样线上/本地都能用一条命令处理，不需要手工改 SQLite。
    """
    init_db()
    conn = connect()
    try:
        phone = normalize_phone(args.phone)
        if phone is None:
            sys.exit("手机号看起来不对")
        user = conn.execute("SELECT * FROM users WHERE phone = ?", (phone,)).fetchone()
        if user is not None:
            conn.execute(
                "UPDATE users SET role = ?, deactivated_at = NULL WHERE id = ?",
                ("admin" if not args.demote else "member", user["id"]),
            )
            conn.commit()
            action = "已降为成员" if args.demote else "已设为管理员"
            print(f"{action}：{user['name']}（id={user['id']}，手机号={phone}）")
            return

        if args.demote:
            sys.exit(f"手机号 {phone} 还没注册，谈不上降级")
        name = args.name or "管理员"
        password = args.password or secrets.token_urlsafe(24)
        cur = conn.execute(
            "INSERT INTO users (name, phone, password_hash, role, created_at, last_login_at)"
            " VALUES (?, ?, ?, 'admin', ?, ?)",
            (name, phone, hash_password(password), utcnow(), utcnow()),
        )
        user_id = int(cur.lastrowid)
        conn.commit()
        print(f"管理员账号已建：{name}（id={user_id}，手机号={phone}）")
        if args.password:
            print("密码已按 --password 设置，请让本人尽快登录后自行修改。")
        else:
            token = create_reset_invite(conn, user_id, user_id)
            conn.commit()
            base = (args.base_url or "http://127.0.0.1:8000").rstrip("/")
            print(f"一次性设置密码链接（24 小时内尽快使用，用一次失效）：{base}/i/{token}")
    finally:
        conn.close()


def backup(args: argparse.Namespace) -> None:
    """备份数据库、上传目录、解析文本目录，以及 data/wiki 这个事实源（裁定 R35 + R81）。

    wiki 单独一份档，成员形状与 uploads 那份一致（`wiki/...`），恢复同样是
    `tar -xzf data/backups/wiki-*.tar.gz -C data/`。tar 走的是整棵目录树、不跳点文件，
    所以 `data/wiki/.git` 整个进档，恢复出来是**带历史**的仓库，不是一堆没版本的 md。
    缺 .git 就当场退出，而不是"少一份档也算成功"：那正是 R35 这个洞的形状——
    备份看着绿，恢复时才发现事实源没进去。

    裁定 R81：data/extracted_text 也进档（`extracted_text-{stamp}.tar.gz`，恢复
    `tar -xzf ... -C data/`）。它是上传件的解析文本，理论上可再生（reindex 重解析），
    但再生要原件与解析器都在位；db 里的 parsed_text_path 指着它，缺了它恢复出来的
    站点是"材料在、引注与检索全断"。目录由 init_db 幂等建出，与 uploads 同口径：
    存在就直接进档，不单独设"缺了就拒"的闸（那是事实源 wiki 才有的待遇）。
    """
    if not (settings.wiki_dir / ".git").exists():
        sys.exit(f"data/wiki 里没有版本库，事实源备不了份：{settings.wiki_dir}")
    settings.backups_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    db_backup = settings.backups_dir / f"db-{stamp}.sqlite3"
    source = sqlite3.connect(settings.db_path)
    try:
        target = sqlite3.connect(db_backup)
        try:
            source.backup(target)
        finally:
            target.close()
    finally:
        source.close()

    shutil.make_archive(
        str(settings.backups_dir / f"uploads-{stamp}"), "gztar",
        root_dir=settings.data_dir, base_dir="uploads",
    )
    shutil.make_archive(
        str(settings.backups_dir / f"extracted_text-{stamp}"), "gztar",
        root_dir=settings.data_dir, base_dir="extracted_text",
    )
    shutil.make_archive(
        str(settings.backups_dir / f"wiki-{stamp}"), "gztar",
        root_dir=settings.data_dir, base_dir="wiki",
    )
    for pattern in (
        "db-*.sqlite3", "uploads-*.tar.gz", "extracted_text-*.tar.gz", "wiki-*.tar.gz",
    ):
        for path in sorted(settings.backups_dir.glob(pattern))[:-args.keep]:
            path.unlink(missing_ok=True)
    print(
        f"备份完成：db-{stamp}.sqlite3 / uploads-{stamp}.tar.gz /"
        f" extracted_text-{stamp}.tar.gz / wiki-{stamp}.tar.gz，"
        f"各保留最近 {args.keep} 份"
    )


def reindex(args: argparse.Namespace) -> None:
    from .services import search

    init_db()
    conn = connect()
    try:
        counts = search.reindex_all(conn)
        conn.commit()
    finally:
        conn.close()
    print(f"共享检索重建完成：{counts}")


def git_push(args: argparse.Namespace) -> None:
    """服务端：把 wiki 提交 push 到 remote 作异地备份（单写者，被拒不自动 pull）。"""
    init_db()
    try:
        repo.ensure_repo()
    except repo.GitError as exc:
        sys.exit(f"data/wiki 的版本库没建起来：{exc}")
    conn = connect()
    try:
        report = git_sync.push(conn, reason="cli")
    finally:
        conn.close()
    print(json.dumps(report, ensure_ascii=False, indent=2) if args.json else _git_report_text(report))
    if not report.get("ok"):
        sys.exit(1)


def git_status(args: argparse.Namespace) -> None:
    """只读：fetch + ahead/behind/dirty/rebase 状态。"""
    report = git_sync.status()
    print(json.dumps(report, ensure_ascii=False, indent=2) if args.json else _git_report_text(report))
    if not report.get("ok"):
        sys.exit(1)


def _git_report_text(report: dict) -> str:
    if report.get("skipped"):
        return f"备份跳过：{report['skipped']}（remote={report.get('remote')}）"
    if report.get("error"):
        extra = report.get("conflicted") or []
        return f"备份失败：{report['error']}" + (
            f"\n冲突文件：{'、'.join(extra)}" if extra else ""
        )
    if "behind" in report:
        return (
            f"远端 {report.get('remote')}/{report.get('branch')}："
            f"落后 {report.get('behind')} / 领先 {report.get('ahead')}；"
            f"工作区{'脏' if report.get('dirty') else '干净'}"
        )
    return f"备份完成：{json.dumps(report, ensure_ascii=False)}"


def token_create(args: argparse.Namespace) -> None:
    """给某个手机号的用户签一张 MCP 接入令牌（原文只打印这一次）。"""
    from .services import api_tokens

    init_db()
    conn = connect()
    try:
        phone = normalize_phone(args.phone)
        if phone is None:
            sys.exit("手机号看起来不对")
        user = conn.execute(
            "SELECT * FROM users WHERE phone = ? AND deactivated_at IS NULL", (phone,)
        ).fetchone()
        if user is None:
            sys.exit(f"手机号 {phone} 没有可用的账号")
        result = api_tokens.create_token(conn, int(user["id"]), args.name or "CLI 签发")
        print(f"令牌已签发：{user['name']}（id={result['id']}，名称={result['name']}）")
        print(f"token（只出现这一次，妥善保存）：{result['token']}")
        print(f"MCP 地址：{settings.public_base_url.rstrip('/')}/mcp")
    finally:
        conn.close()


def token_list(args: argparse.Namespace) -> None:
    from .services import api_tokens

    init_db()
    conn = connect()
    try:
        rows = api_tokens.list_tokens(conn)
        if args.json:
            print(json.dumps(rows, ensure_ascii=False, indent=2))
            return
        if not rows:
            print("还没有签发任何 MCP 令牌")
            return
        for row in rows:
            state = "已吊销" if row["revoked_at"] else "有效"
            used = row["last_used_at"] or "从未"
            print(f"#{row['id']}｜{row['user_name']}｜{row['name']}｜{state}｜最近使用：{used}")
    finally:
        conn.close()


def token_revoke(args: argparse.Namespace) -> None:
    from .services import api_tokens

    init_db()
    conn = connect()
    try:
        if api_tokens.revoke_token(conn, args.id):
            print(f"令牌 #{args.id} 已吊销")
        else:
            print(f"令牌 #{args.id} 不存在或早已吊销")
    finally:
        conn.close()


def show_plugins(args: argparse.Namespace) -> None:
    """列出 app.toml 启用的插件。"""
    from .plugins import get_plugins

    plugins = get_plugins()
    if args.json:
        print(json.dumps(
            [{"id": p.id, "name": p.name, "nav": p.nav,
              "routers": len(p.routers()), "tools": len(p.tools())}
             for p in plugins],
            ensure_ascii=False, indent=2,
        ))
        return
    if not plugins:
        print("没有启用任何插件（app.toml 的 [plugins] enabled 为空）")
        return
    for plugin in plugins:
        print(f"{plugin.id}\t{plugin.name}\t路由 {len(plugin.routers())} 个\t工具 {len(plugin.tools())} 个")


def show_config(args: argparse.Namespace) -> None:
    """校验 app.toml 并打印解析后的配置（不改任何文件）。"""
    from .wiki_config import get_config

    config = get_config()
    payload = config.as_site_payload()
    payload.update(
        {
            "agent_persona": config.agent_persona,
            "agent_rules": config.agent_rules,
            "ingest_system_prompt": config.ingest_system_prompt,
            "source_path": str(config.source_path) if config.source_path else None,
        }
    )
    if args.json:
        print(json.dumps(payload, ensure_ascii=False, indent=2))
        return
    if args.check:
        print("app.toml 校验通过" + (f"：{config.source_path}" if config.source_path else "（使用内置默认值）"))
        return
    print(f"站点名：{config.site_name}")
    print(f"描述：{config.description}")
    print(f"页面类型：{'、'.join(f'{k}={v}' for k, v in config.type_labels.items())}")
    print(f"配置来源：{config.source_path or '内置默认值'}")


def main() -> None:
    parser = argparse.ArgumentParser(prog="app.cli")
    sub = parser.add_subparsers(dest="command", required=True)

    p_seed = sub.add_parser("seed", help="建管理员账号与 LLM-Wiki vault（SCHEMA/index/log）")
    p_seed.add_argument("--admin-phone")
    p_seed.add_argument("--admin-password")
    p_seed.add_argument("--admin-name")
    p_seed.set_defaults(func=seed)

    p_backup = sub.add_parser(
        "backup", help="备份数据库、上传与解析文本目录、wiki 事实源（含 .git 历史）"
    )
    p_backup.add_argument("--keep", type=int, default=14)
    p_backup.set_defaults(func=backup)

    sub.add_parser("reindex", help="重建共享语料的全文检索").set_defaults(func=reindex)

    p_plugins = sub.add_parser("plugins", help="列出已启用的插件")
    p_plugins.add_argument("--json", action="store_true", help="输出 JSON")
    p_plugins.set_defaults(func=show_plugins)

    p_config = sub.add_parser("config", help="校验并列印 app.toml 解析结果")
    p_config.add_argument("--check", action="store_true", help="只校验，不打印完整配置")
    p_config.add_argument("--json", action="store_true", help="输出 JSON（脚本用）")
    p_config.set_defaults(func=show_config)

    p_git_push = sub.add_parser("git-push", help="把 wiki 提交 push 到 remote 作异地备份")
    p_git_push.add_argument("--json", action="store_true", help="输出 JSON（脚本用）")
    p_git_push.set_defaults(func=git_push)

    p_git_status = sub.add_parser("git-status", help="只读：fetch + ahead/behind/dirty")
    p_git_status.add_argument("--json", action="store_true", help="输出 JSON（脚本用）")
    p_git_status.set_defaults(func=git_status)

    p_token_create = sub.add_parser("token-create", help="给用户签发 MCP 接入令牌（原文只打印一次）")
    p_token_create.add_argument("--phone", required=True, help="令牌所属用户的手机号")
    p_token_create.add_argument("--name", help="令牌名称（例如 mac-dsh）")
    p_token_create.set_defaults(func=token_create)

    p_token_list = sub.add_parser("token-list", help="列出全部 MCP 令牌（不含原文）")
    p_token_list.add_argument("--json", action="store_true", help="输出 JSON")
    p_token_list.set_defaults(func=token_list)

    p_token_revoke = sub.add_parser("token-revoke", help="吊销一张 MCP 令牌")
    p_token_revoke.add_argument("--id", type=int, required=True, help="令牌编号（token-list 里的 #id）")
    p_token_revoke.set_defaults(func=token_revoke)

    p_admin = sub.add_parser("admin", help="把手机号设为管理员（未注册则建号，可发一次性设密链接）")
    p_admin.add_argument("--phone", required=True)
    p_admin.add_argument("--name")
    p_admin.add_argument("--password")
    p_admin.add_argument("--base-url", help="生成一次性设密链接时用的站点地址")
    p_admin.add_argument("--demote", action="store_true", help="降为普通成员（默认是升管理员）")
    p_admin.set_defaults(func=set_admin)

    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
