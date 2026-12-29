"""脚本生成入口。

2.0 当前默认走“逐行剧本模式”：
- 一行一个 beat
- 保留原行文本
- LLM 只补 2.0 beat 元数据

旧的 screenplay-first 复杂链路已退出默认主路径。
本模块保留原有导入路径，只作为 literal workflow 的兼容薄壳。
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from novelvideo.workflows.literal_script_writing import (
    LiteralScriptWritingWorkflow,
    create_literal_script_writing_workflow,
)

if TYPE_CHECKING:
    from novelvideo.cognee import CogneeStore


# 旧调用方仍从本模块导入该名称。
ScriptWritingWorkflow = LiteralScriptWritingWorkflow


def create_script_writing_workflow(
    cognee_store: "CogneeStore",
    visual_style: str = "",
    genre: str = "",
    story_setting: str = "",
    spine_template: str = "drama",
) -> ScriptWritingWorkflow:
    """将旧脚本入口的模板参数映射到逐行工作流的音频模式。"""
    del visual_style
    return create_literal_script_writing_workflow(
        cognee_store=cognee_store,
        output_dir=getattr(cognee_store, "output_dir", ""),
        genre=genre,
        story_setting=story_setting,
        audio_type_mode="narrated" if spine_template == "narrated" else "literal",
    )


__all__ = [
    "ScriptWritingWorkflow",
    "create_script_writing_workflow",
]
