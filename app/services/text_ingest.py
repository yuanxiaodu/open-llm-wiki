"""Archive actual human messages as sources; never accept generated source text."""
from __future__ import annotations

from io import BytesIO
from fastapi import UploadFile

from . import uploads


def ingest_message(conn, session_id: int, actor_id: int, actor: str,
                   message_id: int | None = None, owner_id: int | None = None) -> dict:
    sql = "SELECT m.* FROM messages m JOIN chat_sessions s ON s.id=m.session_id WHERE m.role='human'"
    params = []
    if message_id is None:
        sql += " AND m.session_id=?"
        params.append(session_id)
    else:
        sql += " AND m.id=?"
        params.append(message_id)
    if owner_id is not None:
        sql += " AND s.user_id=?"
        params.append(owner_id)
    row = conn.execute(sql + " ORDER BY m.seq DESC LIMIT 1", params).fetchone()
    if row is None or not row["content"].strip():
        raise ValueError("没有可访问的人类原文消息")
    previous = conn.execute("SELECT id,orig_filename FROM upload_files WHERE message_id=? AND source_kind='message' ORDER BY id LIMIT 1", (row["id"],)).fetchone()
    if previous:
        archived = uploads.ingest_raw(conn, previous["id"], previous["orig_filename"], actor)
        return {"upload_id": previous["id"], "raw_path": archived, "message_id": row["id"], "unchanged": True}
    # 领域闸（2026-12-29）：新归档前判相关性；已归档的 unchanged 早退不受影响。
    # 自定义 Key（迁移 0019）：分类调用走触发者自己的端点（配了的话）；
    # save_upload → finalize_upload 的视觉段由 finalize 自己现查现挂。
    from . import llm, llm_keys, scope
    with llm.using_override(llm_keys.get(conn, actor_id)):
        verdict = scope.check_relevance(row["content"])
    scope.record_usage(conn, actor_id, verdict.get("usage"))
    if not verdict["relevant"]:
        conn.commit()  # 分类用量先落账再拒绝：拒绝路径没有别的写
        raise ValueError(f"这段文字与知识库领域无关：{verdict['reason'] or '不属于本库记录范围'}。没有归档。")
    filename = f"message-{row['id']}.txt"
    saved = uploads.save_upload(conn, row["id"], actor_id,
        UploadFile(filename=filename, file=BytesIO(row["content"].encode("utf-8"))))
    conn.execute("UPDATE upload_files SET source_kind='message' WHERE id=?", (saved["upload_id"],))
    archived = uploads.ingest_raw(conn, saved["upload_id"], filename, actor)
    if archived is None:
        raise ValueError("消息原文已保存，但 raw 归档失败，请重试")
    conn.commit()
    return {"upload_id": saved["upload_id"], "raw_path": archived, "message_id": row["id"]}
