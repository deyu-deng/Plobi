"""`plobi-knowledge` — 笔记（官方预置插件）。

提供：
1. 两个声明式 UI 位置（`plugin.yaml` 的 `slots:`）：侧栏全屏笔记入口 + 工作区右栏笔记页签；
2. 随附写作规范 Skill（`plobi-knowledge:note-writing`）；
3. 通过宿主统一上下文注入口（`ctx.register_context_provider`）向当前 Agent 注入
   与其相关的笔记标题与路径，并告知可用的 `note_*` 工具集与写作规范 Skill。
"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any, Dict, Optional

logger = logging.getLogger(__name__)

_PLUGIN_DIR = Path(__file__).resolve().parent
_SKILL_PATH = _PLUGIN_DIR / "skills" / "note-writing" / "SKILL.md"
_MAX_INJECTED_NOTES = 20


def _resolve_agent_id(context: Dict[str, Any], fallback_agent_id: str) -> str:
    """从本轮上下文解析当前 Agent 的身份键。"""
    for key in ("agent_id", "profile"):
        val = str(context.get(key) or "").strip()
        if val:
            return val
    agent_obj = context.get("agent")
    if agent_obj is not None:
        for attr in ("agent_id", "profile", "name"):
            val = str(getattr(agent_obj, attr, "") or "").strip()
            if val:
                return val
    return str(fallback_agent_id or "").strip()


def _build_agent_notes_context(
    context: Dict[str, Any],
    *,
    fallback_agent_id: str = "",
) -> Optional[str]:
    """向统一上下文注入口提供当前 Agent 相关的笔记标题、路径与工具提示。"""
    agent_id = _resolve_agent_id(context or {}, fallback_agent_id)
    if not agent_id or agent_id in {"default", "master", "l1", "conductor"}:
        return None

    try:
        from plobi.console.router import agent_notes
        from plobi.human.notes_view import BrainNotConfigured

        payload = agent_notes(agent_id)
    except BrainNotConfigured:
        return None
    except Exception as exc:  # noqa: BLE001 — 笔记上下文注入失败绝不阻断对话
        logger.debug("plobi-knowledge context provider skipped for %s: %s", agent_id, exc)
        return None

    if not payload or not isinstance(payload, dict):
        return None

    notes = payload.get("notes") or []
    lines = [
        "<agent_notes>",
        "以下笔记归属于你（给人阅读的长期笔记）。可用 `note_read`、`note_write`、`note_search` 工具读写检索；撰写或整理新笔记前建议查看 skill `plobi-knowledge:note-writing` 以遵循统一格式：",
    ]
    if notes:
        for item in notes[:_MAX_INJECTED_NOTES]:
            title = str(item.get("title") or "").strip()
            rel_path = str(item.get("path") or "").strip()
            if title or rel_path:
                lines.append(f"- {title or rel_path} (`{rel_path}`)")
        if len(notes) > _MAX_INJECTED_NOTES:
            lines.append(f"- … 共 {len(notes)} 篇，可用 `note_search` 按关键词检索更多。")
    else:
        lines.append("- 当前暂无归属于你的笔记；需要沉淀给人阅读的长期笔记时，可用 `note_write` 创建并在 Frontmatter 中设置 `belongs`。")
    lines.append("</agent_notes>")
    return "\n".join(lines)


def register(ctx) -> None:
    """注册笔记规范 Skill 与统一上下文注入口。"""
    if _SKILL_PATH.is_file():
        try:
            ctx.register_skill(
                "note-writing",
                _SKILL_PATH,
                description="规范长期笔记的 YAML Frontmatter、目录、摘要与双链结构。",
            )
        except Exception as exc:  # noqa: BLE001
            logger.warning("plobi-knowledge failed to register skill note-writing: %s", exc)

    fallback_id = getattr(ctx, "agent_id", "")
    ctx.register_context_provider(
        lambda context: _build_agent_notes_context(context, fallback_agent_id=fallback_id),
        key="plobi-knowledge:agent-notes",
        priority=45,
        scope="turn",
        position="suffix",
    )
