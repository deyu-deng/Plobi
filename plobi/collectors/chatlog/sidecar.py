"""chatlog sidecar 现在**缺哪一步**——四种状态各给一句不同的话（WP-SOCIAL-SOURCES-PLUGGABLE 判据 8）。

存在的理由只有一个：这台机器上"采不到"有四种完全不同的原因，而产品面以前把它们糊成
"一切正常只是没数据"。顺序按**依赖链**判，第一个缺的就是该说的那句——
**产物 → 密钥 → 在听**，只有**没产物**时才问构建工具 Go（10-11 修正：Go 按落点纪律
装在 `D:/Runtimes/Languages/Go` 且刻意不进 PATH，产物早已建好，先问 Go 就等于永远怪错人）。

不在这里放安装串：那条链已经在用户看得见的地方（桌面启动台账 / 托盘那一行的 enableHint，
见 `apps/desktop/electron/deferred-sidecars.ts` 的 chatlog 定义）。**同一句话不在两处真源**
（裁定 94），本模块只回答"现在缺哪一步"。

三个 `chatlog.json` 各归谁（10-11 现核，别再笼统说"配置为空"）：
1. ``$PLOBI_HOME/plobi/chatlog.json`` = **采集器的配置真源**，由 :func:`config.config_path()` 解析，
   里面是 ``mode/enabled/talkers/poll_minutes``；这台现核**不空**（148 B，10-10 14:18，
   ``mode=blacklist`` / ``enabled=true`` / ``poll=10``）。本模块不读它。
2. ``$PLOBI_HOME/chatlog/chatlog.json`` = **chatlog 引擎自己的**配置，桌面把 `CHATLOG_DIR` 钉到这里
   （`apps/desktop/electron/chatlog-keys.ts`）；这台现核是空 ``{}``（那次取密钥没成，见下面第 4 点）。
   引擎写的 ``chatlog-server.json`` 也在这一档，密钥只落这一份。
3. ``~/.chatlog/chatlog.json`` = 上游的默认落点，也就是 C 盘那份。这台现核**不存在**，
   而且**不该存在**——运行数据禁残留 C 盘（`D:\\_POLICY`），桌面那条钉 `CHATLOG_DIR` 就是为这件事。
4. 桌面侧那份"第二真源"（旧 `main.ts` 硬编产物候选 + 自己读 ``~/.chatlog`` 判密钥）已经合并掉：
   产物路径只读本模块 :func:`resolved_binary` 那一格（`WP-SIDECAR-STATE-SINGLE-SOURCE`，`e5ce5ba8`），
   密钥只走上面第 2 条那一份文件（`7ee37708`）。本模块判"密钥有没有"时**读的就是那一份文件**
   （:func:`data_key_present`，只看有没有、绝不读值），环境变量只是它的另一张脸——
   以前只看环境变量，于是用户手工登进配置的密钥在面上说"没设"。
"""

from __future__ import annotations

import json
import os
import shutil
from pathlib import Path
from typing import Mapping, Optional

__all__ = ["STATE_READY", "STATE_GO_MISSING", "STATE_BUILD_MISSING",
           "STATE_KEY_MISSING", "STATE_NOT_LISTENING", "data_key_present",
           "diagnose", "engine_config_dir", "note_for"]

STATE_GO_MISSING = "go_missing"
STATE_BUILD_MISSING = "build_missing"
STATE_KEY_MISSING = "key_missing"
STATE_NOT_LISTENING = "not_listening"
STATE_READY = "ready"

#: 一句话只描述"缺的是哪一步"，并且**不许出现文件名、环境变量名、命令行**——
#: 裁定 203 第 1 条：这些句子会原样上屏（抽屉里那句「本机前提」），而"去把某个变量设成什么"
#: 是把一步藏进"你该自己去知道"，等于没指路。缺的那一步要说得出名字，也要说得出我们为什么不自己动。
_NOTES = {
    # 这两句以前是写给开发看的（"没有 Go 构建工具""差的是那一次构建"），而它原样上屏给
    # 装完软件的人看——他既不知道 Go 是什么，也不该被指去自己编译。运行组件是**我们该随
    # 包带上的东西**，没带上是我们的问题，所以这两句只说"这份安装不完整、重装或反馈"。
    # 构建细节（Go、CGO、go build）留在 PROBE 的日志里，不进这句话。
    STATE_GO_MISSING: "微信信源插件缺少采集组件（chatlog）：该组件随微信信源插件分发，"
                      "不再随宿主应用打包。请在设置 → 插件中更新或重新安装「微信」信源插件。",
    STATE_BUILD_MISSING: "微信信源插件的采集组件（chatlog）未就位：该组件随微信信源插件分发。"
                         "请在设置 → 插件中更新或重新安装「微信」信源插件。",
    STATE_KEY_MISSING: "微信的数据密钥还没拿到：库就在本机，但解不开，所以一条也采不到。"
                       "点开关的时候产品会自己从本机的微信取一次，不需要你抄任何东西；"
                       "这次没取到的话，下面那句就是没取到的原因。",
    STATE_NOT_LISTENING: "5030 上没人在应答：前置三步都齐了，但采集服务没在跑。点开关会再拉一次；"
                         "一直不应答就当它是坏了，不是「还没配」。",
    # 这一句不许缩成「采集器活着」五个字：读到 `ready` 的人会以为什么都采得到。
    # 「不装钩子」是裁 188 拍的，但"不装"与"读侧不说"是两件事——缺的那一族要说得出名字。
    # 核它的命令：`python scripts/plobi/verify_chatlog_window_cell.py` 里 `vendor_hook_markers` 那三项（本版全 0 命中）。
    STATE_READY: "采集器活着，读的是已解密到本地的库；实时接收（微信不打开也在听）与任意好友资料"
               "那一族不在这版二进制里——这部分采不到，但也别当成坏了。",
}

BIN_ENV = "PLOBI_CHATLOG_BIN"
DATA_KEY_ENV = "CHATLOG_DATA_KEY"
IMG_KEY_ENV = "CHATLOG_IMG_KEY"
#: 引擎那一档的两个文件名——桌面 `chatlog-keys.ts` 里是同一对常量，别各写一份。
ENGINE_CONFIG_FILES = ("chatlog-server.json", "chatlog.json")
#: vendored Go 工程与它的构建落点都在这条腿自己家上（裁 187 归位）。
VENDOR_DIR = Path("vendor") / "chatlog"


def engine_config_dir(env: Mapping[str, str]) -> Path:
    """chatlog 引擎自己读的那一档配置目录（密钥的真源落点）。"""
    explicit = (env.get("CHATLOG_DIR") or "").strip()
    if explicit:
        return Path(explicit)
    from plobi_constants import get_plobi_home

    return get_plobi_home() / "chatlog"


def _engine_config(env: Mapping[str, str]) -> dict:
    """引擎自己那份配置（`chatlog-server.json` / `chatlog.json`）——**只读形状，不外带值**。

    这里返回的是整份 dict，调用方**只许取 `data_dir`／`account` 这类形状**；
    `data_key` 的值一个字都不许往外带（`data_key_present` 那条纪律：密钥只判"有没有"）。
    """
    directory = engine_config_dir(env)
    for name in ENGINE_CONFIG_FILES:
        try:
            loaded = json.loads((directory / name).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if isinstance(loaded, dict):
            return loaded
    return {}


def account_candidates(env: Optional[Mapping[str, str]] = None) -> list[str]:
    """本机账号的**候选**微信 id（按可能性从高到低，重复的只留第一次）。

    WeChat 4.x 把数据放在 `…/xwechat_files/{账号目录名}/`，而**目录名不是裸 wxid**：
    上游 Go 侧把整段叫 `AccountName`（`vendor/chatlog/internal/wechat/process/windows/
    detector_windows.go:38`），这台现读是 `wxid_bipxx6h3hlvp22_c19c`——真正的 wxid 是
    `wxid_bipxx6h3hlvp22`，末尾那四截是目录哈希。

    所以这里只**摆候选**：账号目录名的每一个下划线前缀 ＋ 整段 ＋ 配置里的 `account`
    那一格（老配置直接写账号名）。**谁是真的由名单验**（`roster.account_username`）——
    这一档不联网、不查库，只负责把候选摆出来。

    目录名一个下划线都没有时（形状不对），候选就只剩那整段；验不过就是验不过，
    **不许拿会话号顶替**（那是"知道是谁"与"有个号"两件事）。
    """
    config = _engine_config(env if env is not None else os.environ)
    raw: list[str] = []

    data_dir = str(config.get("data_dir") or "").strip()
    if data_dir:
        raw.append(Path(data_dir.replace("\\", "/")).name)
    account = str(config.get("account") or "").strip()
    if account:
        raw.append(account)

    out: list[str] = []
    for item in raw:
        if not item:
            continue
        candidates = [item]
        # 每一个下划线处的前缀：`wxid_bipxx6h3hlvp22_c19c` ⇒ `wxid`／`wxid_bipxx6h3hlvp22`
        # ／整段。**不假设后缀是几位**（这一格现读是四位，但那是巧合不是规则）。
        head = item
        while "_" in head:
            head = head.rsplit("_", 1)[0]
            if head:
                candidates.append(head)
        for candidate in candidates:
            if candidate not in out:
                out.append(candidate)
    return out


def data_key_present(env: Mapping[str, str]) -> bool:
    """`data_key` 到底有没有——**只看有没有，绝不读值、绝不外传长度之外的东西**。

    环境变量不是真源：引擎起服务时读的是 `$CHATLOG_DIR/chatlog*.json` 里那一份
    （桌面 `chatlog-keys.ts::serverConfigReady` 判的就是它），用户手工登进来的值
    也落在那儿。以前这里只看环境变量，于是"手工填了密钥，面上仍说没设"——
    那句话把唯一还活着的那条路也判死了。
    ``img_key`` 不参与判断：`manager.go:323` 硬性要的只有 dataKey，
    图片是**能力差异**（声明式能力位），不是"缺一步"。
    """
    if (env.get(DATA_KEY_ENV) or "").strip():
        return True
    directory = engine_config_dir(env)
    for name in ENGINE_CONFIG_FILES:
        try:
            loaded = json.loads((directory / name).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if isinstance(loaded, dict) and str(loaded.get("data_key") or "").strip():
            return True
    return False


def note_for(state: str) -> str:
    return _NOTES.get(state, f"没记到的采集器状态 {state!r}：不去猜它属于哪一种。")


def _plugin_binary_dirs(repo_root: Path | None) -> list[Path]:
    """微信信源插件（`wechat-source`）分发的 chatlog 二进制目录候选（插件优先，不依赖宿主）。"""
    dirs: list[Path] = []
    try:
        from plobi_constants import get_plobi_home

        plobi_home = get_plobi_home()
    except Exception:
        plobi_home = Path.home() / ".plobi"

    # 1. 用户已安装的微信信源插件目录（~/.plobi/plugins/wechat-source/bin 或 sources/wechat/bin）
    dirs.append(plobi_home / "plugins" / "wechat-source" / "bin")
    dirs.append(plobi_home / "plugins" / "sources" / "wechat" / "bin")

    # 2. 仓库/随插件目录（plugins/sources/wechat/bin）
    if repo_root is not None:
        dirs.append(Path(repo_root) / "plugins" / "sources" / "wechat" / "bin")
    else:
        project_root = Path(__file__).resolve().parents[3]
        dirs.append(project_root / "plugins" / "sources" / "wechat" / "bin")
    return dirs


def binary_candidates(env: Mapping[str, str] | None = None, repo_root: Path | None = None) -> list[str]:
    """产物候选：**环境变量优先**，其次微信信源插件自有目录（随插件分发），最后兼容旧 vendor 目录。"""
    env = os.environ if env is None else env
    explicit = (env.get(BIN_ENV) or "").strip()
    if explicit:
        return [explicit]

    candidates: list[str] = []
    for bin_dir in _plugin_binary_dirs(repo_root):
        for name in ("chatlog.exe", "chatlog"):
            candidate = str(bin_dir / name)
            if candidate not in candidates:
                candidates.append(candidate)

    # 兼容旧路径（未迁移的开发环境）
    legacy_root = Path(repo_root) if repo_root else Path(__file__).resolve().parent
    legacy_bin = legacy_root / VENDOR_DIR / "bin"
    for name in ("chatlog.exe", "chatlog"):
        candidate = str(legacy_bin / name)
        if candidate not in candidates:
            candidates.append(candidate)
    return candidates


def resolved_binary(
    env: Mapping[str, str] | None = None,
    repo_root: Path | None = None,
) -> Optional[str]:
    """当前真实存在的产物路径，没有就 `None`。

    存在的理由只有一个（`WP-SIDECAR-STATE-SINGLE-SOURCE` 判据 1）：桌面要 spawn 时读**这一个**答案，
    不许在 `main.ts` 里再列一份候选——那份候选就是第二条真源。
    """
    return next((c for c in binary_candidates(env, repo_root) if Path(c).is_file()), None)


def diagnose(
    *,
    env: Mapping[str, str] | None = None,
    healthy: Optional[bool] = None,
    repo_root: Path | None = None,
) -> tuple[str, str]:
    """(状态, 一句话)。``healthy=None`` 时不去探端口（只判前置三步）。"""
    env = os.environ if env is None else env

    if healthy is True:
        # 5030 都探得活，就不要再回头说"你 Go 没装"——那是自相矛盾的一句话。
        return STATE_READY, note_for(STATE_READY)

    has_binary = any(Path(c).is_file() for c in binary_candidates(env, repo_root))

    # 有产物就不提 Go：Go 只是"建不出产物"的原因，产物都在了还怪 PATH 上没 go，
    # 说出来的那句"为什么采不到"就是假的（10-11 早上现核到：Go 装在
    # D:\Runtimes\Languages\Go 且**刻意不进 PATH**，产物已由 WP-CHATLOG-SIDECAR-BUILD 建好，
    # 而面上仍然报 go_missing）。没产物时才问构建工具在不在——`GO_BINARY` 可以指绝对路径。
    if not has_binary and not shutil.which((env.get("GO_BINARY") or "go"), path=env.get("PATH")):
        return STATE_GO_MISSING, note_for(STATE_GO_MISSING)

    if not has_binary:
        return STATE_BUILD_MISSING, note_for(STATE_BUILD_MISSING)

    if not data_key_present(env):
        return STATE_KEY_MISSING, note_for(STATE_KEY_MISSING)   # 只看有没有，绝不读值

    if healthy is False:
        return STATE_NOT_LISTENING, note_for(STATE_NOT_LISTENING)
    return STATE_NOT_LISTENING, "还没探过 5030：前置三步齐了，但采集器活着没活着没验过。"
