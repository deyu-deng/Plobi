"""插件的**打包与版本钉**（深档机制第五刀 · 规格 ``Docs/specs/plugin-sandbox.md`` §2.5）。

两样东西，都是「钉」：

* **版本钉** —— manifest 里的 ``engines.plobi``：这份包要哪个版本的宿主。
  宿主版本不满足 ⇒ **那个插件不加载**（不自动降级、不偷偷装老版本），且**说清**
  （要哪个版本、这台是哪个）。
* **内容钉** —— 按**内容**算的 sha256（相对路径 ＋ 字节），**不碰 mtime/size**
  （DSH 的已知缺陷：它拿 mtime/size 当版本号，改一个字节认不出来）。

信任根是**宿主本地那一份**：用户点头时（或装上时）宿主把当时那份哈希钉进自己的配置
（``plugins.entries.<key>.content_hash``）；后来字节变了 ⇒ 哈希对不上 ⇒
**那份同意不再算数**（能力一律不放行）⇒ 要重新点一次头。

⚠️ **照实说**：哈希**只认字节**、**不认签名**——没有商店就没有签名链（调研档 §2
「桌面应用没有商店 ⇒ 信任根得自己造」）。所以哈希挡的是**意外改动**与**装后被动过**，
不是「谁写的」。

打包工具（``plobi plugins pack``）**只发不编**：它不跑任何构建（不 npm/vite/pip），
只校验形态并写下内容钉——产物由插件作者自己构建好随包发来（抄 DSH：插件构建产物，
宿主只路由与装配）。
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from packaging.specifiers import InvalidSpecifier, SpecifierSet
from packaging.version import InvalidVersion

logger = logging.getLogger(__name__)

__all__ = [
    "PACKAGE_FORMAT",
    "PACKAGE_LOCK_NAME",
    "PLUGIN_HOST_ENGINE",
    "PluginPackagingError",
    "content_hash",
    "engine_requirement_met",
    "host_version",
    "package_files",
    "package_lock_path",
    "read_package_lock",
    "verify_package_lock",
    "write_package_lock",
]


#: 宿主自己认的那一个引擎名（对标 ``engines.vscode``／``minAppVersion``）。
PLUGIN_HOST_ENGINE = "plobi"

#: 包锁文件（**工具定死的形态**：作者打包时写下，宿主核它）。
PACKAGE_LOCK_NAME = "plobi.lock.json"

#: 包锁格式版本（形状变了就 +1，旧锁按「不认识」处理）。
PACKAGE_FORMAT = 1

#: 这些不进内容哈希：编译噪声、版本库、装机的临时件——它们不是**产物**。
_EXCLUDED_DIRS = frozenset(
    {
        "__pycache__",
        ".git",
        ".hg",
        ".svn",
        ".venv",
        "venv",
        "node_modules",
        ".pytest_cache",
        ".mypy_cache",
        ".ruff_cache",
    }
)

#: 同样不进哈希（编译产物／机器上的杂物）。
_EXCLUDED_SUFFIXES = (".pyc", ".pyo")

#: 同样不进哈希（**锁自己**不能算进自己的哈希；机器上的杂物）。
_EXCLUDED_NAMES = frozenset({PACKAGE_LOCK_NAME, ".DS_Store", "Thumbs.db"})

#: 版本要求的形状：可选的运算符 ＋ 数字版本（1~3 段）。
_VERSION_CLAUSE = re.compile(r"^(>=|<=|==|!=|>|<|\^|~)?\s*(\d+(?:\.\d+){0,2})$")


class PluginPackagingError(RuntimeError):
    """这个包的形态或版本要求有问题（**说清**，别静默）。"""


def host_version() -> str:
    """宿主自己的版本号（插件声明 ``engines.plobi`` 时对的就是它）。"""
    from plobi_cli import __version__

    return str(__version__)


def _clause_to_specifier(clause: str) -> str:
    """一句要求 ⇒ 一句 PEP 440 约束（``^``／``~`` 按 npm 的意思翻过去）。"""
    match = _VERSION_CLAUSE.match(clause.strip())
    if not match:
        raise PluginPackagingError(f"版本要求看不懂：{clause!r}")
    operator = match.group(1) or ""
    version = match.group(2)
    parts = [int(part) for part in version.split(".")]
    while len(parts) < 3:
        parts.append(0)
    major, minor, patch = parts
    base = f"{major}.{minor}.{patch}"

    if operator == "^":
        # npm 的 caret：0.x 锁小版本，0.0.x 锁补丁，1.x 锁大版本。
        if major > 0:
            upper = f"<{major + 1}.0.0"
        elif minor > 0:
            upper = f"<0.{minor + 1}.0"
        else:
            upper = f"<0.0.{patch + 1}"
        return f">={base},{upper}"
    if operator == "~":
        if "." not in version:  # ~1 ⇒ >=1,<2
            upper = f"<{major + 1}.0.0"
        else:  # ~1.2 / ~1.2.3 ⇒ >=…,<1.3
            upper = f"<{major}.{minor + 1}.0"
        return f">={base},{upper}"
    if operator == "":
        return f"=={base}"
    return f"{operator}{base}"


def normalize_engine_requirement(raw: str) -> str:
    """把 ``engines.plobi`` 的写法归一成一句 PEP 440 约束。

    收得下的写法：``>=0.3.0``、``>``、``<=``、``<``、``==``、``!=``、``^0.3.0``、
    ``~0.3.0``、裸版本（当**精确**版本）；逗号或空格并列（**都要满足**）。
    看不懂 ⇒ 抛 :class:`PluginPackagingError`（**fail closed**：认不出来就不许加载）。
    """
    text = str(raw or "").strip()
    if not text:
        raise PluginPackagingError("版本要求是空的")
    clauses = [part for part in re.split(r"[,\s]+", text) if part.strip()]
    if not clauses:
        raise PluginPackagingError("版本要求里没有一句能读的要求")
    specifiers = ",".join(_clause_to_specifier(clause) for clause in clauses)
    try:
        SpecifierSet(specifiers)
    except InvalidSpecifier as exc:
        raise PluginPackagingError(f"版本要求看不懂：{text!r}") from exc
    return specifiers


def engine_requirement_met(
    requirement: Optional[str],
    version: Optional[str] = None,
) -> Tuple[bool, str]:
    """这份包要哪个版本的宿主？⇒ ``(满足吗, 不满足时的话)``。

    * 满足 ⇒ ``(True, "")``；
    * 不满足 ⇒ ``(False, "这个插件要 Plobi >= 0.4.0，这台是 0.3.4")``；
    * 看不懂 ⇒ ``(False, "这个插件的版本要求看不懂：…")``（**fail closed**）。
    """
    host = version or host_version()
    if requirement is None:
        return True, ""
    try:
        spec = SpecifierSet(normalize_engine_requirement(requirement))
    except PluginPackagingError as exc:
        return False, f"这个插件的版本要求看不懂（{requirement!r}）：{exc}"
    try:
        met = spec.contains(host, prereleases=True)
    except InvalidVersion:
        return False, f"这台 Plobi 的版本号看不懂：{host!r}"
    if met:
        return True, ""
    return False, f"这个插件要 Plobi {requirement}，这台是 {host}"


# ── 内容钉（按内容算，不碰 mtime/size）──────────────────────────────────────


def _file_digest(path: Path) -> str:
    """一个文件的 sha256（软链按**链目标**算，跟 git 一个路子 ⇒ 换成软链也认得出）。"""
    if path.is_symlink():
        target = os.readlink(path)
        return hashlib.sha256(("symlink:" + target).encode("utf-8")).hexdigest()
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def package_files(package_dir: Path) -> Dict[str, str]:
    """包里**算进内容哈希**的那些文件：``{相对路径: sha256}``（正斜杠，排序过）。"""
    package_dir = Path(package_dir)
    if not package_dir.is_dir():
        return {}
    found: Dict[str, str] = {}
    for root, dirs, files in os.walk(package_dir):
        dirs[:] = sorted(name for name in dirs if name not in _EXCLUDED_DIRS)
        root_path = Path(root)
        for name in sorted(files):
            if name in _EXCLUDED_NAMES or name.endswith(_EXCLUDED_SUFFIXES):
                continue
            relative = (root_path / name).relative_to(package_dir).as_posix()
            try:
                found[relative] = _file_digest(root_path / name)
            except OSError as exc:
                raise PluginPackagingError(f"读不了 {relative}：{exc}") from exc
    return dict(sorted(found.items()))


def content_hash(package_dir: Path) -> str:
    """这份包的**内容哈希**：``sha256:<hex>``。

    覆盖「相对路径 ＋ 字节」⇒ **改一个字节 ⇒ 哈希变**（mtime/size 认不出的那件事，
    这里认得出）。编译噪声与版本库不进哈希（它们不是产物）。
    """
    digest = hashlib.sha256()
    for relative, file_digest in package_files(package_dir).items():
        digest.update(relative.encode("utf-8"))
        digest.update(b"\0")
        digest.update(file_digest.encode("ascii"))
        digest.update(b"\0")
    return f"sha256:{digest.hexdigest()}"


# ── 包锁（工具定死的形态）────────────────────────────────────────────────────


def package_lock_path(package_dir: Path) -> Path:
    """包锁文件的位置（就在包里）。"""
    return Path(package_dir) / PACKAGE_LOCK_NAME


def read_package_lock(package_dir: Path) -> Optional[Dict[str, Any]]:
    """读包锁；没有 ⇒ ``None``（这个包没钉过）。"""
    path = package_lock_path(package_dir)
    if not path.is_file():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise PluginPackagingError(f"包锁读不出来（{path.name}）：{exc}") from exc
    if not isinstance(data, dict):
        raise PluginPackagingError(f"包锁的形状不对（{path.name}）")
    return data


def write_package_lock(package_dir: Path) -> Dict[str, Any]:
    """**钉住这个包**：校验形态 ＋ 写下内容钉。

    * manifest 得有 ``engines.plobi``（**版本钉**是包形态的一部分；没有 ⇒ 这个包
      钉不住版本，工具当场拒）。
    * 锁里记：格式版本、名字、版本、版本要求、内容哈希、逐文件摘要。

    **只发不编**：这里不跑任何构建命令——产物由插件作者自己构建好随包发来。
    """
    package_dir = Path(package_dir)
    if not package_dir.is_dir():
        raise PluginPackagingError(f"这个目录不在：{package_dir}")

    manifest = read_manifest(package_dir)
    name = str(manifest.get("name") or package_dir.name).strip()
    version = str(manifest.get("version") or "").strip()
    engines = manifest.get("engines")
    requirement = ""
    if isinstance(engines, dict):
        requirement = str(engines.get(PLUGIN_HOST_ENGINE) or "").strip()
    if not requirement:
        raise PluginPackagingError(
            f"这个包没写 engines.{PLUGIN_HOST_ENGINE}（版本钉）⇒ 钉不住版本"
        )
    met, reason = engine_requirement_met(requirement)
    if not met:
        raise PluginPackagingError(reason)

    lock = {
        "format": PACKAGE_FORMAT,
        "name": name,
        "version": version,
        "engines": {PLUGIN_HOST_ENGINE: requirement},
        "content_hash": content_hash(package_dir),
        "files": package_files(package_dir),
    }
    package_lock_path(package_dir).write_text(
        json.dumps(lock, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    return lock


def verify_package_lock(package_dir: Path) -> Tuple[bool, str, List[str]]:
    """核包锁：包里的字节还跟锁上记的一样吗？⇒ ``(一样吗, 话, 变了的文件)``。

    没有锁 ⇒ ``(True, "", [])``（这个包没钉过，**不拦**——浅档插件照旧）。
    """
    lock = read_package_lock(package_dir)
    if lock is None:
        return True, "", []
    expected = str(lock.get("content_hash") or "")
    if not expected:
        raise PluginPackagingError("包锁里没有内容哈希")
    actual = content_hash(package_dir)
    if actual == expected:
        return True, "", []
    changed = changed_files(package_dir, lock)
    return (
        False,
        f"包里的内容跟它的记录对不上（记录 {expected[:19]}…，现在 {actual[:19]}…）",
        changed,
    )


def changed_files(package_dir: Path, lock: Dict[str, Any]) -> List[str]:
    """哪些文件跟包锁上记的不一样（**认得出是哪个**）。"""
    recorded = lock.get("files")
    if not isinstance(recorded, dict):
        return []
    live = package_files(package_dir)
    changed: List[str] = []
    for relative, digest in recorded.items():
        current = live.get(str(relative))
        if current is None:
            changed.append(f"{relative}（没了）")
        elif current != str(digest):
            changed.append(f"{relative}（变了）")
    for relative in live:
        if relative not in recorded:
            changed.append(f"{relative}（多了）")
    return sorted(changed)


def read_manifest(package_dir: Path) -> Dict[str, Any]:
    """读包里的 ``plugin.yaml``（认不得就当空 ⇒ 上面的校验会拒）。"""
    from utils import fast_safe_load

    for name in ("plugin.yaml", "plugin.yml"):
        path = Path(package_dir) / name
        if not path.is_file():
            continue
        try:
            data = fast_safe_load(path.read_text(encoding="utf-8"))
        except Exception as exc:  # noqa: BLE001 — 形态坏了就说清
            raise PluginPackagingError(f"manifest 读不出来（{name}）：{exc}") from exc
        return data if isinstance(data, dict) else {}
    raise PluginPackagingError("包里没有 plugin.yaml")
