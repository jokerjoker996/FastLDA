"""无窗口 TypeScript 核心桥；参数数组安全传递，不使用 shell 或网络。"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path
from typing import Any, Optional


class CliError(RuntimeError):
    def __init__(self, message: str, report: Optional[dict[str, Any]] = None) -> None:
        super().__init__(message)
        self.report = report or {}


def command_prefix(cli_path: Optional[str | os.PathLike[str]] = None) -> list[str]:
    """定位当前源码树或显式 CLI；打包 Python 单独使用时必须传 cli_path。"""
    configured = Path(cli_path) if cli_path is not None else None
    environment = os.environ.get("FASTLDA_DESIGN_CLI")
    if configured is None and environment:
        configured = Path(environment)
    script = configured or Path(__file__).resolve().parents[2] / "scripts" / "fastlda-design.mjs"
    if not script.is_file():
        raise CliError(
            "找不到无窗口设计 CLI；请在源码仓库运行，或传 cli_path=/path/to/scripts/fastlda-design.mjs",
            {"ok": False, "issues": [{"code": "E_CLI_UNAVAILABLE", "path": "cli_path", "message": str(script)}]},
        )
    node = os.environ.get("FASTLDA_NODE") or shutil.which("node")
    if not node:
        raise CliError("未找到 Node.js 24+；离线文档编辑仍可用，但编译和几何校验需要随附 CLI", {"ok": False, "issues": [{"code": "E_CLI_UNAVAILABLE", "path": "node", "message": "node not found"}]})
    return [node, str(script)]


def run_cli(arguments: list[str], *, cli_path: Optional[str | os.PathLike[str]] = None, timeout_s: float = 120) -> dict[str, Any]:
    """执行一次有界、无窗口调用；stdout 的最后一行是机器报告。"""
    if timeout_s <= 0:
        raise ValueError("timeout_s 必须大于 0")
    try:
        completed = subprocess.run(
            [*command_prefix(cli_path), *arguments], capture_output=True, text=True,
            encoding="utf-8", timeout=timeout_s, check=False,
        )
    except subprocess.TimeoutExpired as error:
        raise CliError("无窗口设计调用超时，未接受任何候选", {"ok": False, "issues": [{"code": "E_TIMEOUT", "path": "$", "message": str(error)}]}) from error
    lines = [line for line in completed.stdout.splitlines() if line.strip()]
    if not lines:
        raise CliError(completed.stderr.strip() or f"设计 CLI 退出码 {completed.returncode}", {"ok": False, "exitCode": completed.returncode})
    try:
        report = json.loads(lines[-1])
    except json.JSONDecodeError as error:
        raise CliError("设计 CLI 没有返回机器可读报告", {"ok": False, "exitCode": completed.returncode}) from error
    if not isinstance(report, dict):
        raise CliError("设计 CLI 报告不是对象")
    if completed.returncode != 0:
        issues = report.get("issues") or []
        first = issues[0] if issues and isinstance(issues[0], dict) else {}
        message = str(first.get("message") or report.get("message") or f"设计 CLI 退出码 {completed.returncode}")
        raise CliError(message, report)
    return report
