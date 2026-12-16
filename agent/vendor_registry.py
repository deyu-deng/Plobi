"""外包 provider 的**真源表**：加一家只改这一处，其余处处派生。

用户 11-15 10:4x 原话：「**所以你有没有做到一个统一的拓展性强入口。不要硬编码提供商。
然后以后在一个地方添加一个provider多处直接同步。你懂我意思吗？**」

这一刀把「加一家要动三张表 ＋ 六个函数」收成**一张表、一行一家**：

* :data:`VENDOR_ROWS` —— 一行一家，装下这一家**特有**的事实：
  怎么起它（命令、argv 模板、权限档）、ACP 怎么问它、能不能回跳、
  登录痕迹落在哪儿、它的会话落在哪儿与字段怎么映射；
* 四张出口表全部**由它派生**（公共形状一个字不改 ⇒ 调用方零改动）：

  ==============================  ==========================================
  出口表                          谁在用
  ==============================  ==========================================
  :data:`EXTERNAL_AGENTS`          通道表（也是屏上名册的源头）
  :data:`LOGIN_HINTS`              登录痕迹表（``tools/offload_tools.py``）
  :data:`RESUME_ARGV`              回跳旗标表（控制台 ``OFFLOAD_RESUME_ARGV``）
  :data:`OFFLOAD_CONTRACT`         契约表（``plobi/delegation/offload_contract.py``）
  ==============================  ==========================================

**加一家 ⇒ 只在 :data:`VENDOR_ROWS` 加一行**，其余处处自己长出来。
这条由 ``tests/plobi/test_vendor_registry.py`` 那条**性质测试**钉住
（「加一行 ⇒ 四张出口表全都长出这一家」）——不是嘴上说的，是可查的。

⚠️ 这一族的老规矩，一条都不许越：

* **没登记 ⇒ 探不到（``None``），不判「没登录」**（那是「我们没核到」，不是「它没登录」）；
* **有文件 ≠ 登上了**：本地痕迹那一列只当提示，不当结论；
* **没实测过的回跳旗标不许编** —— 表里写的就是 :data:`NO_RESUME_FLAG` 那一句。
"""

from __future__ import annotations

import dataclasses
import logging
import os
import sys
from pathlib import Path
from typing import Any, Optional

logger = logging.getLogger(__name__)

# ── 权限档（CodeBuddy 那一套是实测出来的，Qoder 那一套拼写不一样）──────────

#: CodeBuddy 自己 ``--help`` 列的档位。哪一档真能零提问地干活是**实测事实**，
#: 不是读说明书读出来的（见 :data:`DEFAULT_PERMISSION_MODE` 的注释）。
PERMISSION_MODES = ("acceptEdits", "bypassPermissions", "default", "plan", "dontAsk", "auto")

#: 默认给**实测过真写得出文件**的那一档。``dontAsk`` 是第一猜：两趟产品路径的跑
#: （22:2x 与 19:0x）都 exit 0、烧掉约 114,700 输入 token、零产出，它自己回的是
#: Write/Bash/PowerShell 都被拒 ⇒ ``bypassPermissions`` 才是真干活的那一档。
DEFAULT_PERMISSION_MODE = "bypassPermissions"

PERMISSION_MODE_ENV = "PLOBI_OFFLOAD_CODEBUDDY_PERMISSION_MODE"
COMMAND_ENV = "PLOBI_OFFLOAD_CODEBUDDY_COMMAND"
EXTRA_ARGS_ENV = "PLOBI_OFFLOAD_CODEBUDDY_EXTRA_ARGS"

#: Qoder CLI 那一家的结构性事实。命令名是 ``qodercli``（``qoder`` 那个垫片会先经过
#: ``~/.qoder/entry/qoder-dispatcher.ps1`` 再回到 ``qodercli``，两条都认，但表里只写一个真名）。
QODER_COMMAND_ENV = "PLOBI_OFFLOAD_QODER_COMMAND"
QODER_PERMISSION_MODE_ENV = "PLOBI_OFFLOAD_QODER_PERMISSION_MODE"
QODER_EXTRA_ARGS_ENV = "PLOBI_OFFLOAD_QODER_EXTRA_ARGS"
#: 它自己 ``--help`` 列的档位。**拼写与 CodeBuddy 不是一套**（``bypass_permissions`` vs
#: ``bypassPermissions``），所以每家各有一份名单，谁也不许拿另一家的名单去校验。
QODER_PERMISSION_MODES = ("default", "accept_edits", "bypass_permissions", "dont_ask", "auto")
#: 默认给**最保守那一档**，不是最开的那一档。CodeBuddy 那边默认放开是有实测依据的
#: （放开才真写文件）；Qoder 这边没测过，未测就选最开的档＝拿他的仓库当试验场。
DEFAULT_QODER_PERMISSION_MODE = "default"
#: Qoder Desktop 起子进程时带这三个变量。CLI 一看到就认定自己是被人从 Agent SDK 里起的，
#: 直接要求 ``--print --input-format stream-json --output-format stream-json`` 并拒绝普通调用
#: （``sdk_invalid_args``）。所以派给它的活必须在把这份环境交出去之前把它们洗掉。
QODER_SDK_ENV = ("QODER_AGENT_SDK_ENTRYPOINT", "QODER_AGENT_SDK_DAEMON", "QODER_AGENT_SDK_VERSION")

#: agy 没有权限档阶梯 —— 一个开关自动批准一切，没有它就提问。哪一路是单开关，
#: 仍然从配置来（通道可以被调回受限那一档）。
AGY_SKIP_ENV = "PLOBI_OFFLOAD_AGY_SKIP_PERMISSIONS"
AGY_COMMAND_ENV = "PLOBI_OFFLOAD_AGY_COMMAND"
AGY_EXTRA_ARGS_ENV = "PLOBI_OFFLOAD_AGY_EXTRA_ARGS"

KIRO_COMMAND_ENV = "PLOBI_OFFLOAD_KIRO_COMMAND"
KIRO_EXTRA_ARGS_ENV = "PLOBI_OFFLOAD_KIRO_EXTRA_ARGS"
KIRO_TRUST_ENV = "PLOBI_OFFLOAD_KIRO_TRUST_ALL_TOOLS"
QWEN_COMMAND_ENV = "PLOBI_OFFLOAD_QWEN_COMMAND"
QWEN_EXTRA_ARGS_ENV = "PLOBI_OFFLOAD_QWEN_EXTRA_ARGS"
QWEN_YOLO_ENV = "PLOBI_OFFLOAD_QWEN_YOLO"
COPILOT_COMMAND_ENV = "PLOBI_OFFLOAD_COPILOT_COMMAND"
COPILOT_EXTRA_ARGS_ENV = "PLOBI_OFFLOAD_COPILOT_EXTRA_ARGS"
COPILOT_ALLOW_ALL_ENV = "PLOBI_OFFLOAD_COPILOT_ALLOW_ALL"
KILO_COMMAND_ENV = "PLOBI_OFFLOAD_KILO_COMMAND"
KILO_EXTRA_ARGS_ENV = "PLOBI_OFFLOAD_KILO_EXTRA_ARGS"
KILO_AUTO_ENV = "PLOBI_OFFLOAD_KILO_AUTO"
#: ``codex exec --help``：``--full-auto`` = 自动批准所有权限请求（沙箱内写文件 OK）。
CODEX_AUTO_ENV = "PLOBI_OFFLOAD_CODEX_FULL_AUTO"
CODEX_COMMAND_ENV = "PLOBI_OFFLOAD_CODEX_COMMAND"
CODEX_EXTRA_ARGS_ENV = "PLOBI_OFFLOAD_CODEX_EXTRA_ARGS"
#: ``claude --help``：``--dangerously-skip-permissions`` = 跳过全部权限提示（官方措辞）。
CLAUDE_SKIP_ENV = "PLOBI_OFFLOAD_CLAUDE_SKIP_PERMISSIONS"
CLAUDE_COMMAND_ENV = "PLOBI_OFFLOAD_CLAUDE_COMMAND"
CLAUDE_EXTRA_ARGS_ENV = "PLOBI_OFFLOAD_CLAUDE_EXTRA_ARGS"
CLINE_COMMAND_ENV = "PLOBI_OFFLOAD_CLINE_COMMAND"
CLINE_EXTRA_ARGS_ENV = "PLOBI_OFFLOAD_CLINE_EXTRA_ARGS"
CLINE_YOLO_ENV = "PLOBI_OFFLOAD_CLINE_YOLO"
GEMINI_COMMAND_ENV = "PLOBI_OFFLOAD_GEMINI_COMMAND"
GEMINI_EXTRA_ARGS_ENV = "PLOBI_OFFLOAD_GEMINI_EXTRA_ARGS"
GEMINI_YOLO_ENV = "PLOBI_OFFLOAD_GEMINI_YOLO"
OPENCODE_COMMAND_ENV = "PLOBI_OFFLOAD_OPENCODE_COMMAND"
OPENCODE_EXTRA_ARGS_ENV = "PLOBI_OFFLOAD_OPENCODE_EXTRA_ARGS"
#: ``opencode run --help`` 现核（v2.0.32）：``--auto`` = 自动批准未被显式拒绝的权限。
OPENCODE_AUTO_ENV = "PLOBI_OFFLOAD_OPENCODE_AUTO"

# ── 厂商的键 ────────────────────────────────────────────────────────────────

AGENT_CODEBUDDY = "codebuddy"
AGENT_AGY = "agy"
AGENT_QODER = "qoder"
#: 裁定 205：ACP 腿（工具在上游闭环执行、回来是文本）不进模型清单，归这一栏。
#: 它们本来就在本机装好、也已登录过 —— 外包这一栏才是它们该出现的地方。
AGENT_OPENCODE = "opencode"
AGENT_CLINE = "cline"
AGENT_GEMINI = "gemini"
#: 11-02 移出额度栏（providers/hub/config.yaml 不再注册这三条 spawn CLI 腿）：codex / claude
#: 归外包这一栏。提示词形状沿用 2026-10-25 接入时对它们各自 ``--help`` 的实测记录，
#: 外包通道多走的是权限旗标那一档。
AGENT_CODEX = "codex"
AGENT_CLAUDE = "claude"
#: 11-08 现核：这两家在这台都装着，而且都是**自己会跑工具的完整 agent**
#: （``kiro-cli --version`` = 2.35.1、``qwen --version`` = 0.26.0）⇒ 按裁定 205 的口径，
#: 它们该出现在外包这一栏（模型选择框那一侧走不了工具闭环的才是它们）。
AGENT_KIRO = "kiro"
AGENT_QWEN = "qwen"
#: 11-08 18:0x 实装并现核这两家（版本号是装完当场 ``--version`` 读到的）：
#: **Copilot CLI 1.0.107**（``@github/copilot``）与 **Kilo Code CLI 7.8.27**（``@kilocode/cli``，MIT）。
AGENT_COPILOT = "copilot"
AGENT_KILO = "kilo"
AGENT_MARVIS = "marvis"

#: 这一家还没有实测过的回跳旗标时，写的就是这一句（**不许拿看起来像的名字顶上去**）。
NO_RESUME_FLAG = "这一家还没有实测过的回跳旗标"

#: argv 的默认排法。``{task}`` 是提示词，``{flags}``／``{extra}`` 是展开位，空的自动丢掉。
DEFAULT_ARGV_TEMPLATE = ("-p", "{task}", "--output-format", "json", "{flags}", "{extra}")


@dataclasses.dataclass(frozen=True)
class ExternalAgentSpec:
    """一家外部 AI 软件「怎么被起来」的结构性事实。

    为什么是一张表而不是 ``if agent == …`` 的梯子：第三家进来时，梯子要在
    ``resolve_command`` / ``permission_flags`` / ``extra_args`` 三个函数里
    各加一条分支，漏一处就是「这家悄悄用了那家的旗标」——CodeBuddy 的
    ``bypassPermissions`` 拼到 Qoder 上根本不是一个合法档位，正是这一类。
    差异收在一格里，公共层只认表。

    ⚠️ **字段与默认值一个字不许改**（公共形状）：屏面与工具面都照着它读。
    """

    name: str
    binary_name: str
    command_env: str
    extra_args_env: str
    permission_modes: tuple[str, ...] = ()
    default_permission_mode: str = ""
    permission_mode_env: str = ""
    #: ``eq`` → ``--permission-mode=x``（CodeBuddy）；``sep`` → ``--permission-mode x``（Qoder）。
    permission_shape: str = "eq"
    permission_prefix: tuple[str, ...] = ()
    #: 没有阶梯的那一家（agy）：只有一个开关，配置为真 ⇒ 给这一串旗标。
    skip_flag: tuple[str, ...] = ()
    skip_permissions_env: str = ""
    #: 这一家**官方那条登录命令**（空 = 没有能一键拉起的登录流程）。
    #: 只登记那种「跑起来自己开浏览器、人点一下同意就行」的；**需要终端交互的不登记**
    #: （kilo 的 ``auth login`` 要人挑 provider：后台起一个没有 TTY 的交互进程只会卡死）。
    login_argv: tuple[str, ...] = ()
    #: 把环境交给子进程之前要洗掉的变量（Qoder 见 :data:`QODER_SDK_ENV`）。
    scrub_env: tuple[str, ...] = ()
    #: 「exit 0 但没落盘 ⇒ 它其实没干活」这条判据**适用于哪几家**。
    #: CodeBuddy 与 agy 是实测出来的；Qoder 还没测过，而 10-22 现读它**读了文件并答对了内容**、
    #: 只是没写文件 —— 对它套这条判据会把一次成功的只读活判成失败。未测 ⇒ 不启用。
    artifact_required: bool = True
    #: argv 的排法。``{task}`` 是提示词，其余按序展开，空的自动丢掉。
    #: CodeBuddy / agy 是**实测跑通**的形状，一个字不改；Qoder 的提示词是变长位置参数
    #: （``[query...]``），写在它后面的选项会被吞进提示词本身 —— 10-22 实测：
    #: ``--output-format json`` 没生效（回包是散文）、``--permission-mode`` 也没生效
    #: （它想写文件时被权限层当场拒掉）。所以这一家必须把选项排在提示词**之前**。
    argv_template: tuple[str, ...] = DEFAULT_ARGV_TEMPLATE


@dataclasses.dataclass(frozen=True)
class VendorContract:
    """一家外部软件在**契约表**里的那一行。

    只收「散在别处、且别处会漂」的那几样事实：ACP 怎么起、回跳旗标、会话落在哪。
    通道怎么起、权限档、登录命令那些就在同一行（:class:`VendorRow`）里，**不重复**。
    """

    id: str
    #: 官方 ACP 注册表（``agentclientprotocol/registry``）里的 id。空 = 官方注册表里没有这一家。
    acp_registry_id: str = ""
    #: 起 ACP 模式的旗标（跟本机那个入口命令配着用）。空 = 没法用 ACP 问它。
    acp_args: tuple[str, ...] = ()
    #: ACP 那一腿的**完整 argv**（入口是**另一个可执行文件**时用）。
    #: 空 = 沿用「本机那个二进制 ＋ 旗标」那一族（:attr:`acp_args`）。
    #: 例：官方 ACP 注册表里 codex 那一行是 ``codex-acp``（不是 ``codex --acp``）。
    acp_command: tuple[str, ...] = ()
    #: ACP 那一腿**要带的环境变量**（官方注册表写明的那些；不带就开不了那一腿）。
    acp_env: tuple[tuple[str, str], ...] = ()
    #: 这一家**直连**（不走出口代理）——走云服务的那几家，走出口连不上它们自己的服务。
    #: 空 = 照旧照 ``network.egress`` 那张表投影（默认行为一个字不变）。
    direct_egress: bool = False
    #: 这一家**有哪几条腿**（``cli``／``acp``，11-16 19:0x 主人拍板并存）。
    #: ACP 腿的那几家**入口命令就是它自己**——旗标可以空（glm 那台 ACP server
    #: 不接旗标），所以「有没有 ACP 入口」不能只看旗标。
    legs: tuple[str, ...] = ("cli",)
    #: 纯 GUI 派活腿目标应用名（如 "Marvis" / "Gemini"），配合 `cua-driver` 后台驱动。
    gui_app: str = ""
    #: GUI 腿在独立桌面 App 未打开时，是否允许回退探测浏览器宿主窗口（如 Gemini 网页版）。
    gui_web_fallback: bool = False
    #: MCP 派活腿声明的服务名与工具名（插件可选声明 `legs` 含 `mcp`）。
    mcp_server: str = ""
    mcp_tool: str = ""
    #: 这一家 ACP 那一支**现核到哪一步**（给日志与 tooltip，不上屏）。
    acp_note: str = ""
    #: 回跳到它自己那条会话的旗标（``{session_id}`` 是唯一允许被替换的槽位）。
    resume_argv: tuple[str, ...] = ()
    #: 没实测过的那家，这里写明「这一家还没有实测过的回跳旗标」。
    resume_note: str = ""
    #: 它的会话在本机哪儿（``plobi/delegation/external_sessions.py`` 里那个读取器的键）。
    session_source: str = ""


@dataclasses.dataclass(frozen=True)
class PathRule:
    """落点规矩：候选从哪来，取哪一个。

    候选每条一种写法（``kind:value|rel``，``rel`` 是落在基目录下的相对路径）：

    ==================  ==================================================
    写法                 意思
    ==================  ==================================================
    ``env:NAME``        环境变量给基目录（没设就当这一条不存在）
    ``home:rel``        家目录下
    ``xdg:rel``         ``XDG_DATA_HOME`` 下
    ``localappdata:rel``  ``LOCALAPPDATA`` 下
    ``appdata:rel``     ``APPDATA`` 下
    ``literal:path``    字面路径（本机实测的老落点）
    ==================  ==================================================

    前面还可以加平台前缀（``darwin:``／``linux:``／``win32:``／``other:``＝非 darwin），
    不带前缀 = 哪台都行。

    取法（:attr:`pick`）：

    * ``first`` —— 第一个候选（环境变量指哪儿就是哪儿，哪怕那儿还没有）；
    * ``first-existing`` —— 第一个**存在**的候选；一个都没有就给第一个。
    """

    candidates: tuple[str, ...] = ()
    pick: str = "first"


@dataclasses.dataclass(frozen=True)
class AccountRule:
    """一"族"客席的**账号清单**从哪读（多账号体系的第一格，11-16）。

    账号清单是**盘上会变的东西**（用户随时切账号、加账号）⇒ 它不进真源表的数据，
    真源表里只放**读它的规矩**：文件在哪、数组键叫什么、哪个字段是账号标识、
    哪个字段是显示名、哪个字段标着"当前登录的是哪个"。

    **读不出名字的那一家也要能列出来**：厂商把昵称加密时（WorkBuddy 的
    ``{"$wbEncrypted": 1, "envelope": ...}``），显示名退到账号标识 ——
    宁可给一个认得出的标识，也不给空白。
    """

    #: 候选文件（``PathRule`` 那套写法：``kind:value|rel``）。
    files: tuple[str, ...] = ()
    #: 文件里那个数组的键（``accounts``／``allAccounts``……）。空 = 顶层就是数组。
    list_keys: tuple[str, ...] = ("accounts", "allAccounts")
    #: 账号标识取哪个字段（``uid``）。
    id_field: str = "uid"
    #: 显示名取哪个字段（``nickname``）。
    label_field: str = "nickname"
    #: 「当前登录的是哪个」取哪个字段（``lastLogin``）。
    current_field: str = "lastLogin"
    #: 名字被加密时的形状里那个标记（``{"$wbEncrypted": 1, ...}``）⇒ 读不出来。
    encrypted_marker: str = "$wbEncrypted"

    # ── 凭据交接（派活时把「哪一个身份」交给厂商）────────────────────────
    #: 厂商认哪个环境变量（**凭据交接的入口**）。空 = 这一族没有交接这一说。
    credential_env: str = ""
    #: 交接的形状：``session`` —— 厂商读的那份快照是
    #: ``{"session": {"account": …, "auth": …}}``（CodeBuddy CLI 现读）。
    credential_kind: str = ""
    #: 身份文件里「当前身份」那一块的键（``account``）。
    account_key: str = "account"
    #: 身份文件里「凭据」那一块的键（``auth``）。
    auth_key: str = "auth"


@dataclasses.dataclass(frozen=True)
class AcpModeMap:
    """ACP 那一腿的**档**怎么对（11-16：ACP 派活腿）。

    **档有两种性质，混不得**（11-15 本机现读三家）：

    * ``permission`` —— **权限档**：说的是「它准你做到哪一步」
      （GLM 三档：default／accept_edits／bypass_permissions；
      Claude 五档：default／acceptEdits／plan／auto／bypassPermissions）；
    * ``agent`` —— **agent 模式**：说的是「它是谁」
      （DevEco 四档：build／ask／goal／plan——干活的那个／问答的那个／出主意的那个）。

    把后者当权限档翻译就是**编**——把「它是谁」说成「它准你做到哪一步」，
    主就会以为派出去的活比实际更宽（或更窄）。⇒ 这一格是**表里声明**的，
    代码只按声明办事，**不按厂商分叉**（真源表一行一家，裁定 94 族）。
    """

    #: ``permission``（权限档）／``agent``（agent 模式）。空 = 这一家没有档。
    kind: str = ""
    #: 归一化档（``read_only``／``edit``／``full_auto``）→ 它那一档的 id。
    #: 成对写：先我们的，后它的。
    mapping: tuple[tuple[str, str], ...] = ()
    #: 不指定档时切到哪一档（空 = 不切，用它自己当前那档）。
    default: str = ""
    #: 一句人话（给日志与 tooltip，不上屏）。
    note: str = ""


@dataclasses.dataclass(frozen=True)
class FirstUserSpec:
    """「去另一张表取第一句用户话」那一跳的映射。

    Marvis 与 OpenCode 的会话名多半是人写的标题，屏上先看**人说的第一句**
    （跟别家同一形状），它自己起的名字另放一格（``source_title``），不丢信息。
    """

    table: str
    id_column: str
    role_column: str
    role_value: str
    order_column: str
    content_column: str
    #: 正文怎么取：``raw``（就是那一列）／``json-field``（那一列是一段 JSON，取 ``text_field``）。
    text_mode: str = "raw"
    text_field: str = ""
    #: 取不到那一列时是否跳过空值行（Marvis 的真库有 ``content is not null`` 那一句）。
    require_content: bool = False


@dataclasses.dataclass(frozen=True)
class SessionSpec:
    """一家外部软件的会话落在哪儿、字段怎么映射。

    **读法只有三种**（照实说：不是六家六套，是三种形状各带字段映射）：

    * ``jsonl-dir`` —— 目录里一堆 ``*.jsonl``，会话号＝文件名；
    * ``sqlite-rows`` —— 一张表若干列，可选「去消息表取第一句用户话」；
    * ``sqlite-kv-json`` —— 表头行 ＋ 一段 JSON 大块（Cursor 那种）。

    正文（transcript）另有一组形状：

    * ``jsonl-dialogue`` —— 一行一条，``type``／``role`` 分派（Qoder、CodeBuddy）；
    * ``jsonl-steps`` —— 一行一个 step，类型各映射一种角色（agy）；
    * ``sqlite-dialogue`` —— 一张消息表（Marvis、OpenCode）；
    * ``sqlite-kv-json`` —— 与会话同一个 KV 大块（Cursor）。
    """

    vendor: str
    #: 会话列表的读法形状。
    shape: str = ""
    #: 正文（transcript）的读法形状。
    transcript_shape: str = ""
    #: jsonl 的摆法：``project-dir``（``<根>/<项目>/<会话号>.jsonl``，Qoder 那一族）／
    #: ``flat``（``<根>/<会话号>.jsonl``，kiro 那一族：会话直接躺在根下，没有项目目录）。
    layout: str = "project-dir"
    #: jsonl 摆法里正文那层的**子目录**（gemini：``chats/``；其余为空）。
    jsonl_subdir: str = ""
    #: 这一家在「会话来源」那一列里的次序（照屏上现在的顺序；不加就排最后）。
    order: int = 0

    # ── 落在哪儿 ─────────────────────────────────────────────────────────
    #: 会话目录（``jsonl-dir`` 用）。
    root_rule: PathRule = dataclasses.field(default_factory=PathRule)
    #: 会话库文件（``sqlite-*`` 用）。
    db_rule: PathRule = dataclasses.field(default_factory=PathRule)
    #: 正文目录（``jsonl-steps`` 用；agy 的 ``brain/<会话号>/…``）。
    transcript_root_rule: PathRule = dataclasses.field(default_factory=PathRule)
    #: 落点解析器的名字（模块级那几只；它们读的就是上面那几条规矩）。
    #: 通用读取器按名字去调它们 ⇒ 别的线 monkeypatch 那个函数时依然生效。
    root_resolver: str = ""
    db_resolver: str = ""
    transcript_root_resolver: str = ""

    # ── 会话号从哪儿来 ───────────────────────────────────────────────────
    #: 会话号＝文件名（``jsonl-dir``）还是表里那一列（``sqlite-*``）——**由形状决定**，
    #: 这里不另设一格（免得两处能各说各话）。
    id_column: str = ""

    # ── 标题 ─────────────────────────────────────────────────────────────
    #: ``jsonl-role``（jsonl 那一族：取第一条那个角色的）／
    #: ``first-user``（去消息表取第一句）／``column``（表里那一列）。
    title_source: str = "column"
    #: jsonl 那一族：哪个角色的第一句算标题（Qoder／CodeBuddy 都是 ``user``）。
    title_role: str = "user"
    title_column: str = ""
    #: 标题列取不到时退到的那一列（agy 的 ``preview``）。
    title_fallback_column: str = ""
    #: 标题列怎么归一：``raw``（原样）／``first-line``（只留第一行）。
    title_norm: str = "raw"
    #: **改名能不能真写回这件软件**（空 = 不能，只在 Plobi 侧生效）。三条路，与读法同源：
    #:
    #: * ``jsonl-record`` —— 改 jsonl 里**厂商自起名那条记录**的标题格
    #:   （CodeBuddy 的 ``ai-title``／``aiTitle``）；它自己没起过名就无处可写，不硬塞。
    #: * ``sidecar-json`` —— 改会话旁挂元数据的标题格（Kiro 的 ``<会话号>.json``／``title``）。
    #: * ``sqlite-column`` —— ``UPDATE <主表> SET <标题列>`` （Marvis／agy／OpenCode／Kilo／Copilot）。
    #:
    #: B 档（Gemini／Cline／Cursor／Qoder 那一族）标题就是**第一句人话**，写回等于改聊天内容；
    #: C 档（Qoder 桌面 App）索引在它自己进程里，本地写了不认 ⇒ 这两档一律留空，
    #: 写回层如实说「这个名字只在 Plobi 里生效」，不假装写成功。
    title_write: str = ""
    #: 第一句用户话那一跳（``title_source == "first-user"`` 时用）。
    first_user: Optional[FirstUserSpec] = None
    #: **厂商自起名的那条记录**（jsonl 那一族）：记录 ``type`` 要是它，
    #: 标题就从它的那一格取（CodeBuddy／WorkBuddy 的 ``ai-title`` 记录带 ``aiTitle``）。
    #: 空 = 不走这一跳（Qoder 那种：没有自起名的记录）。
    title_record_type: str = ""
    #: 上面那条记录里标题所在的那一格（``aiTitle``）。
    title_record_field: str = ""
    #: 取标题时剥掉的那层包裹（``<user_query>``）：厂商把**人说的那一句**裹在里面，
    #: 外面还压着一层系统提醒（``<system-reminder>``）⇒ 不剥就是一串机器话。
    title_strip_wrapper: str = ""
    #: 剥完那层包裹**取哪一边**：``inside``（人话在包裹里面：agy／cline）／
    #: ``outside``（人话在包裹**后面**：gemini——那一大段是上下文，人话才在它后头）。
    strip_wrapper_mode: str = "inside"
    #: 这些值**不算标题**（kiro 的 ``[user]``／``None`` 是占位：它自己没起出名字）
    #: ⇒ 换一个来源取（先退到 jsonl 里那句人话，再退到会话号）。
    title_placeholder_values: tuple[str, ...] = ()

    # ── 项目 / 工作目录 ─────────────────────────────────────────────────
    #: ``none``／``column``（表里那一列）／``json-uri-list``（一列 JSON 列表，取第一项解码）／
    #: ``jsonl-field``（jsonl 记录里那一格）／``jsonl-workspace``（jsonl 里 ``workspace-directories``）／
    #: ``workspace-json``（工作区那一列指的是 ``workspaceStorage/<id>/workspace.json``）。
    project_mode: str = "none"
    project_column: str = ""
    project_field: str = ""

    # ── 时间 ─────────────────────────────────────────────────────────────
    #: ``mtime``（文件修改时间）／``state-json``（会话目录里的 ``state.json``）／
    #: ``column-local``（本地时间 ISO）／``column-epoch-ms``（epoch 毫秒）。
    updated_mode: str = "mtime"
    updated_column: str = ""
    #: 时间那一列空着时退到这一列（Cursor 的 ``lastUpdatedAt`` 空了就看 ``createdAt``）。
    updated_fallback_column: str = ""

    # ── 表与过滤 ─────────────────────────────────────────────────────────
    #: 主表名（``sqlite-rows`` 用）。
    table: str = ""
    #: 排序（``sqlite-rows`` 用），照抄厂商自己的排序。
    order_by: str = ""
    #: 归档那一列（``sqlite-kv-json`` 用）。
    archived_column: str = ""
    #: 会话号要跳过的前缀（Cursor 的草稿）。
    skip_id_prefixes: tuple[str, ...] = ()
    #: 要跳过的会话号（Cursor 的 ``empty-state-draft``）。
    skip_ids: tuple[str, ...] = ()
    #: 另放一格 ``source_title``（Marvis、OpenCode）。
    emit_source_title: bool = False
    #: 能不能把话送进去：``never``／``has-project``（Qoder）／``capability``（问能力表）。
    sendable_mode: str = "never"
    #: 「这一家读不读得动」怎么说：``always``（目录型，扫不到只是没会话）／
    #: ``db-exists``（库在就算读得动）／``db-and-sessions``（库在**且**真有会话才算）。
    readable_mode: str = "always"
    #: 读不到时照实说的那一句（**不编机制、不说「它没有对话」**）。
    missing_reason: str = ""
    #: 库在但一条会话都没有时照实说的那一句。
    empty_reason: str = ""

    # ── jsonl 那一族怎么分派角色 ────────────────────────────────────────
    #: 记录里「类型」在哪一格（``type``／kiro 的 ``kind``）。
    record_kind_field: str = "type"
    #: 记录 ``type`` 要是这几个之一（空 = 不看 type）。
    accept_types: tuple[str, ...] = ()
    #: 记录 ``role`` 要是这几个之一（空 = 不看 role）。
    accept_roles: tuple[str, ...] = ()
    #: 角色是 ``type`` 自己（Qoder），还是 ``role`` 那一格（CodeBuddy）。
    role_from_type: bool = False
    #: 正文在那条记录的哪一格（``message.content``／``content``／kiro 的 ``data.content``）。
    content_path: str = "content"
    #: 取不到时退到哪一格。
    content_fallback: str = ""
    #: 内容块里「类型」在哪一格（kiro 的块用 ``kind`` 而不是 ``type``）。
    content_block_kind_field: str = "type"
    #: 内容块里正文在哪一格（kiro 的块把正文放在 ``data`` 里）。
    content_block_text_field: str = "text"
    #: 时间戳那一格。
    ts_field: str = ""
    #: 时间戳那一格的**点路径**（kiro：``data.meta.timestamp``）；空 = 用 ``ts_field`` 扁平取。
    ts_path: str = ""
    #: 时间怎么归一：``raw``（原样）／``epoch-s``（epoch **秒**）／``epoch-ms``／``local``（ISO→本地串）。
    ts_mode: str = "raw"

    # ── jsonl 那一族：会话号／项目／时间从哪来 ─────────────────────────
    #: **首记录**那一族：会话号从 jsonl 第一条记录的那一格取（gemini 的 ``sessionId``）；
    #: 空 = 会话号＝文件名。
    header_id_field: str = ""
    #: 时间从首记录的那一格取（gemini 的 ``lastUpdated``）；空 = 走 ``updated_mode``。
    header_updated_field: str = ""
    #: 工作目录从旁挂的**小文件**里取（gemini 的 ``.project_root``，一行一个路径）；
    #: 相对会话目录。
    project_file: str = ""

    # ── 旁挂元数据（sidecar）那一族 ─────────────────────────────────────
    #
    # 有些家把**会话本身的元数据**写在正文文件旁边的一个 JSON 里（kiro：
    # ``<会话号>.json`` 里有 title／cwd／updated_at，正文在同名 ``.jsonl`` 里）。
    #: 旁挂那个文件在哪（相对会话目录；``{session_id}`` 是会话号占位）。
    sidecar_glob: str = ""
    #: sidecar 里标题在哪一格（kiro：``title``）。
    sidecar_title_field: str = ""
    #: sidecar 里工作目录在哪一格（kiro：``cwd``）。
    sidecar_project_field: str = ""
    #: sidecar 里时间在哪一格（kiro：``updated_at``）。
    sidecar_updated_field: str = ""

    # ── 正文（transcript）怎么读 ────────────────────────────────────────
    #: jsonl 正文在会话目录下的相对位置（``*/<会话号>.jsonl``）。
    transcript_glob: str = ""
    #: jsonl 正文那一条的**类型 → 角色**（两种 jsonl 形状共用这一张：
    #: ``jsonl-steps`` 的 ``USER_INPUT``→user…／``jsonl-dialogue`` 的 kiro ``Prompt``→user…）。
    kind_roles: tuple[tuple[str, str], ...] = ()
    #: jsonl 正文里要剥掉的那层包裹（agy 的 ``<USER_REQUEST>``）。
    strip_wrapper: str = ""
    #: 上面那层只对哪个角色剥（agy 的是**人说的**那层，回复不剥）。
    strip_wrapper_roles: tuple[str, ...] = ("user",)
    #: jsonl 正文里这些内容当「没说话」（agy 的 ``None``）。
    skip_contents: tuple[str, ...] = ()
    #: 上面那一条只对哪个角色生效（agy 的 ``None`` 是回复里的，不是人说的）。
    skip_contents_roles: tuple[str, ...] = ("assistant",)
    #: 正文那张消息表（``sqlite-dialogue`` 用）。
    transcript_table: str = ""
    transcript_id_column: str = ""
    transcript_role_column: str = ""
    transcript_content_column: str = ""
    transcript_order_column: str = ""
    transcript_ts_column: str = ""
    # ── 「每会话一个目录、里面两个 JSON」那一族（cline）────────────────
    #: 那份元数据 JSON 的文件名（相对会话目录）。
    meta_glob: str = ""
    #: 元数据里会话号／标题／工作目录／时间各在哪一格。
    meta_id_field: str = ""
    meta_title_field: str = ""
    meta_project_field: str = ""
    meta_updated_field: str = ""
    #: 时间那一格空着时退到这一格（cline 的 ``ended_at`` 空了就看 ``started_at``）。
    meta_updated_fallback_field: str = ""
    #: 正文那份 JSON 的文件名（相对会话目录）。
    messages_glob: str = ""
    #: 正文里消息数组在哪一格；消息的 role／正文／时间各在哪一格。
    messages_field: str = ""
    message_role_field: str = ""
    message_content_field: str = ""
    message_ts_field: str = ""
    #: 消息时间怎么归一：``local``（ISO）／``epoch-ms``（epoch 毫秒）。
    message_ts_mode: str = "local"

    #: 正文那两张表（``sqlite-parts``：消息表 ＋ 块表）——kilo 把正文拆成两表：
    #: 消息表只说**谁说的**，正文在块表里（每块一行）。
    transcript_part_table: str = ""
    transcript_part_message_column: str = ""
    transcript_part_content_column: str = ""
    transcript_part_order_column: str = ""
    #: 消息表里**这条消息自己的 id**（块表靠它挂上去；kilo 是 ``id``）。
    transcript_message_id_column: str = ""
    #: 消息那一列是**一段 JSON**：角色在哪一格（kilo 的 ``data`` 里写着 ``role``）。
    transcript_data_column: str = ""
    transcript_role_field: str = ""

    #: **角色编在列名里**那一族（copilot 的 ``turns`` 表）：一行一个 turn，
    #: 人说的那一句与它答的那一句各占一列 ⇒ 两列名都写在这张表里。
    turn_user_column: str = ""
    turn_assistant_column: str = ""
    #: 正文的时间怎么归一：``local``／``epoch``。
    transcript_ts_mode: str = "local"
    #: 正文那一列怎么取字：``raw``／``json-field``（user）／``json-parts``（assistant）。
    user_text_mode: str = "raw"
    user_text_field: str = ""
    assistant_text_mode: str = "raw"
    #: 正文那张表要不要「内容不为空」那一句（Marvis 的真库有）。
    require_transcript_content: bool = False

    # ── KV 大块那一族（Cursor）──────────────────────────────────────────
    #: 表头表与 KV 表。
    headers_table: str = ""
    kv_table: str = ""
    #: KV 的键前缀（``composerData:``）。
    kv_key_prefix: str = ""
    #: 表头里工作区那一列。
    workspace_column: str = ""
    #: 工作区那一格在 ``workspaceStorage/<id>/workspace.json`` 里，取这几个键之一。
    workspace_json_keys: tuple[str, ...] = ()
    #: 大块里对话在 ``conversationMap``、顺序在 ``fullConversationHeadersOnly``。
    kv_map_key: str = ""
    kv_order_key: str = ""
    #: 气泡类型 → 角色。
    kv_role_types: tuple[tuple[Any, str], ...] = ()
    kv_text_keys: tuple[str, ...] = ()


@dataclasses.dataclass(frozen=True)
class InstallSpec:
    """一家**怎么装**（用户 11-15 13:0x：「假设用户的是全新的电脑。只下了我们的 Plobi。
    用户第一次点配置的『+』的时候。没有下载就引导用户下载相关软件并引导登录。」）。

    这一族事实是**给新用户的第一扇门**：它回答「怎么把它装上」，
    通道表（:class:`ExternalAgentSpec`）回答「装好之后怎么把活交给它」。
    两件事分开记，**不许把没实测过的派活事实混进来**。
    """

    #: 装它的那条命令（人话，可复制到终端跑）。空 = 这一家没有可复制的命令（只给官方页）。
    command: str = ""
    #: 包名（npm／pypi）—— 查得到版本的那种事实。
    package: str = ""
    #: 官方下载页（点开就是下载或下载说明）。
    homepage: str = ""
    #: 装完之后它的命令叫什么（人认得出来的那一个）。
    binary: str = ""
    #: 一句说明（有什么坑、为什么给这一条）。
    note: str = ""
    #: 这条安装事实**是不是现核过的**（11-15 现核：npm registry／PyPI／官网探活）。
    #: False ⇒ 必须带一句「照官方文档写的，没在本机实测过」。
    verified: bool = False


@dataclasses.dataclass(frozen=True)
class VendorRow:
    """**真源表的一行**：一家外部软件的全部「这一家特有」的事实。

    四张出口表都由这一行派生（见本模块顶部那张对照表）。
    加一家 provider ⇒ **只在这里加一行**。
    """

    id: str
    binary_name: str
    command_env: str
    extra_args_env: str

    #: 这一家**能不能派活**（进外包通道那一栏）。False = 只读它的会话，还没接进通道
    #: （Marvis、Cursor 就是这一档：它们有自己的会话，但没接成外包目标）。
    offloadable: bool = True

    #: 这一家**是什么**（一句人话，给名册用）。空 = 还没写，别装成有。
    #:
    #: 两种来源，别混：**本机实测过**的那几家写在
    #: ``plobi/delegation/external_capabilities.py`` 的 ``VENDORS[..].blurb``
    #: （写的是「会话长什么样 + 能拿它干什么」）；**没实测过**的写在这里，
    #: 只照**官方公开信息**（ACP 官方注册表的 ``agent.json``、npm／PyPI 包元数据）
    #: 说明「它是谁家的什么东西」，**不含任何本机实测结论**——
    #: 本机能不能派活看 :attr:`offloadable`，能不能接着说话看 :attr:`resume_argv`。
    blurb: str = ""

    # ── 装 ─────────────────────────────────────────────────────────────
    #: 这一家**怎么装**（新用户的第一扇门：点「+」时屏上给的就是它）。
    install: InstallSpec = dataclasses.field(default_factory=InstallSpec)

    # ── 通道 ─────────────────────────────────────────────────────────────
    permission_modes: tuple[str, ...] = ()
    default_permission_mode: str = ""
    permission_mode_env: str = ""
    permission_shape: str = "eq"
    permission_prefix: tuple[str, ...] = ()
    skip_flag: tuple[str, ...] = ()
    skip_permissions_env: str = ""
    login_argv: tuple[str, ...] = ()
    scrub_env: tuple[str, ...] = ()
    artifact_required: bool = True
    argv_template: tuple[str, ...] = DEFAULT_ARGV_TEMPLATE
    #: 这台机器上它住在便携目录、不在 PATH 时的那条落点（别处没有就当没装）。
    portable_fallback: str = ""
    #: 厂商自己那条「我登没登」的探针（列模型／doctor 那一类；空 = 没登记）。
    login_probe: tuple[str, ...] = ()

    # ── 登录 ─────────────────────────────────────────────────────────────
    #: 本地凭据落点（只探在不在，**不读内容**）。空 = 没登记 ⇒ 探不到，不判没登录。
    login_hints: tuple[str, ...] = ()

    # ── ACP ──────────────────────────────────────────────────────────────
    acp_registry_id: str = ""
    acp_args: tuple[str, ...] = ()
    #: ACP 那一腿的**完整 argv**（入口是**另一个可执行文件**时用）。
    #: 空 = 沿用「本机那个二进制 ＋ 旗标」那一族（:attr:`acp_args`）。
    #: **与 :attr:`acp_args` 互斥**（两格都填 ⇒ 说不清走的是哪条命令 ⇒ 性质测试判红）。
    #: ACP 那一腿**要带的环境变量**（官方注册表在分发项里写明的那几个）。
    #: 例：Muse 要 ``MUSE_EXPERIMENTAL_ACP=on``、VTCode 要 ``VT_ACP_ENABLED=1``——
    #: 不带它，它根本不开 ACP 那一腿。空 = 不带任何环境变量（多数家）。
    acp_env: tuple[tuple[str, str], ...] = ()
    #: 这一家**直连**（不走出口代理）——见 :attr:`VendorContract.direct_egress`。
    #: 走云服务的那几家：**走出口连不上自己的服务**（11-17 实测 ``session/new`` 当场
    #: 被拒 -32603「… service failure」）；直连就通 ⇒ 这一格是结构性事实。
    direct_egress: bool = False
    acp_command: tuple[str, ...] = ()
    acp_note: str = ""
    # ── 派活腿 ───────────────────────────────────────────────────────────
    #: 这一家**有哪几条腿**（``cli`` 命令行／``acp`` 协议）。
    #: **可以有多条**（主人 11-16 19:0x 拍板：「并存，Agent 自己判断什么好用就用哪个」）。
    #: 纯 ACP 客席只有后者——它们没有一条跑通的命令行腿（11-16 派活腿）。
    legs: tuple[str, ...] = ("cli",)
    #: **不点名时**走哪一条（空 = ``legs`` 的第一条）。
    #: 默认腿是**实测跑通过的那条** ⇒ 不点名时每一家的行为一个字不变。
    prefer_leg: str = ""
    #: 纯 GUI 派活腿目标应用名（如 "Marvis" / "Gemini"），配合 `cua-driver` 后台驱动，不按厂商硬编码。
    gui_app: str = ""
    #: GUI 腿在独立桌面 App 未打开时，是否允许回退探测浏览器宿主窗口（如 Gemini 网页版）。
    gui_web_fallback: bool = False
    #: MCP 派活腿声明的服务名与工具名（插件声明 `legs` 含 `mcp` 时由首席选用）。
    mcp_server: str = ""
    mcp_tool: str = ""
    #: ACP 那一腿的**档**怎么对（权限档／agent 模式；表里声明，代码不按厂商分叉）。
    acp_modes: Optional[AcpModeMap] = None

    # ── 回跳 ─────────────────────────────────────────────────────────────
    resume_argv: tuple[str, ...] = ()
    resume_note: str = ""

    # ── 会话 ─────────────────────────────────────────────────────────────
    session: Optional[SessionSpec] = None

    # ── 多账号 ───────────────────────────────────────────────────────────
    #: 这一族的**账号清单**从哪读（规矩在表里，账号在盘上）。空 = 这一族只有一种身份。
    accounts_rule: Optional[AccountRule] = None

    # ── 派生 ─────────────────────────────────────────────────────────────
    def to_spec(self) -> ExternalAgentSpec:
        """这一行在**通道表**里的形状（字段与默认值照旧）。"""
        return ExternalAgentSpec(
            name=self.id,
            binary_name=self.binary_name,
            command_env=self.command_env,
            extra_args_env=self.extra_args_env,
            permission_modes=self.permission_modes,
            default_permission_mode=self.default_permission_mode,
            permission_mode_env=self.permission_mode_env,
            permission_shape=self.permission_shape,
            permission_prefix=self.permission_prefix,
            skip_flag=self.skip_flag,
            skip_permissions_env=self.skip_permissions_env,
            login_argv=self.login_argv,
            scrub_env=self.scrub_env,
            artifact_required=self.artifact_required,
            argv_template=self.argv_template,
        )

    def to_contract(self) -> VendorContract:
        """这一行在**契约表**里的形状。"""
        return VendorContract(
            id=self.id,
            acp_registry_id=self.acp_registry_id,
            acp_args=self.acp_args,
            acp_command=self.acp_command,
            acp_env=self.acp_env,
            direct_egress=self.direct_egress,
            acp_note=self.acp_note,
            legs=self.legs,
            gui_app=self.gui_app,
            gui_web_fallback=self.gui_web_fallback,
            mcp_server=self.mcp_server,
            mcp_tool=self.mcp_tool,
            resume_argv=self.resume_argv,
            resume_note=self.resume_note,
            session_source=self.session.vendor if self.session else "",
        )


# ── 真源表本体：一家一份客席清单 ──────────────────────────────────────────
#
# 一行 = 一家外部软件的**客席事实**（怎么装、用什么身份、有几条腿、会话落在哪个库），
# 现在它们住在各自的客席插件里：``plugins/guests/<id>/plugin.yaml`` 的 ``guest:`` 段。
# 本模块只负责**读**、折成 ``VendorRow``、按清单里的 ``order`` 排回名册的顺序——
# 形状一样、派生一样、下游（``offload_surface`` / ``compute_router`` / HID）一个字都不用改。
#
# 为什么搬出去：这些字段以前是"加一家要动宿主源码"的字面量。搬进插件之后，
# 加一家／改一家＝放一份清单在盘上，**不用碰宿主、不用发版**；而且"这家软件的两副面孔"
# （额度面 ``plugins/model-providers/<id>/`` ＋ 客席面 ``plugins/guests/<id>/``）
# 终于住在同一个 id 下面，而不是一半在插件、一半在宿主。
#
# ⚠️ 一行只能有一个出处：同一个 id 两份清单直接报错，不许"两处都算"。
# ⚠️ 顺序 = 屏上名册的顺序（``plobi/delegation/offload_surface.py`` 照这份次序列出来）：
#    清单里的 ``order`` 就是搬进来之前那一行的位置，**不要随手重排**。

#: 名字排位落不到具体位置时的兜底：排在所有写明 ``order`` 的之后。
_UNPLACED = 1e9


def _rows_from_guest_plugins() -> tuple[VendorRow, ...]:
    """名册本体：读遍盘上的客席插件，按 ``order`` 排成一行一家。"""
    from agent import guest_plugins

    try:
        plugins = guest_plugins.load_guest_plugins()
    except Exception as exc:  # noqa: BLE001 - 装不上照实报，不许装作没这几家
        logger.error("客席插件装不上，名册这次是空的：%s", exc)
        return ()

    if not plugins:
        logger.warning(
            "一个客席插件都没读到（plugins/guests 空了？）——客席名册是空的，"
            "屏上不会出现任何外部软件"
        )
        return ()

    built: list[VendorRow] = []
    owner: dict[str, guest_plugins.GuestPlugin] = {}
    for plugin in plugins:
        where = f"{plugin.source}:{plugin.path}"
        row = guest_plugins.coerce_dataclass(VendorRow, plugin.guest, where=where)
        if row.id in owner:
            raise ValueError(
                f"{where}: id={row.id!r} 与 {owner[row.id].path} 撞了——"
                "同一家只能有一份客席清单"
            )
        owner[row.id] = plugin
        built.append(row)

    by_id = {row.id: row for row in built}
    keys: dict[str, float] = {}

    def _key(plugin: guest_plugins.GuestPlugin, trail: tuple[str, ...] = ()) -> float:
        """``order`` 是正数位次；只写了 ``after`` 的插在锚点后面（+0.5）。"""
        if plugin.key in keys:
            return keys[plugin.key]
        if plugin.order is not None:
            value = float(plugin.order)
        elif plugin.after and plugin.after in by_id and plugin.after not in trail:
            anchor = owner[by_id[plugin.after].id]
            value = _key(anchor, trail + (plugin.key,)) + 0.5
        elif plugin.after:
            if plugin.after not in by_id:
                logger.warning(
                    "客席插件 %s 说排在 %r 后面，名册里没这一家 ⇒ 排到末尾", plugin.key, plugin.after
                )
            value = _UNPLACED
        else:
            value = _UNPLACED
        keys[plugin.key] = value
        return value

    return tuple(sorted(built, key=lambda row: (_key(owner[row.id]), row.id)))


VENDOR_ROWS: tuple[VendorRow, ...] = _rows_from_guest_plugins()



# ── 四张出口表：全部由真源表派生 ───────────────────────────────────────────
#
# 这一段是这一刀的要害：**加一家 ⇒ 下面四张表自己长出来**。
# 每一张的派生函数都收一份 rows 参数 —— 性质测试就是拿「加了一行的表」去跑它们
# （``tests/plobi/test_vendor_registry.py``）。

Rows = tuple[VendorRow, ...]


def external_agent_specs(rows: Rows = VENDOR_ROWS) -> dict[str, ExternalAgentSpec]:
    """**出口表一**：通道表（也是屏上名册的源头）。"""
    return {row.id: row.to_spec() for row in rows if row.offloadable}


def contract_map(rows: Rows = VENDOR_ROWS) -> dict[str, VendorContract]:
    """**出口表二**：契约表（ACP 起法／回跳旗标／会话来源）。"""
    return {row.id: row.to_contract() for row in rows if row.offloadable}


def has_acp_entry(spec: Any) -> bool:
    """「有没有 ACP 入口」——**只有一份答案**（裁定 94 族）。

    三种形态都算**有**入口：

    * **旗标**（``acp_args``）：``cline --acp``；
    * **另一个可执行文件**（``acp_command``）：官方注册表里 codex 那一行是 ``codex-acp``；
    * **入口就是它自己**（旗标空，但那一腿就是 ACP）：glm 那台 ACP server 不接旗标。

    只看旗标会把后两种说成「没有入口」⇒ 探针不探它、屏上那一格永远停在「＋」
    （11-16 第十刀第二步接了 23 家之后，这个漏法会让装好的那几家也点不动）。

    ``spec`` 可以是真源表那一行（:class:`VendorRow`），也可以是契约表那一行
    （:class:`VendorContract`）——两边的格子同名，答案一样。
    """
    if spec is None:
        return False
    return bool(spec.acp_args or spec.acp_command or "acp" in spec.legs)


def has_gui_entry(spec: Any) -> bool:
    """「有没有 GUI 派活腿入口」（由真源表声明 `legs` 含 `gui` 或 `gui_app` 非空）。"""
    if spec is None:
        return False
    return bool("gui" in (getattr(spec, "legs", ()) or ()) or getattr(spec, "gui_app", ""))


def has_mcp_entry(spec: Any) -> bool:
    """「有没有 MCP 派活腿入口」（由真源表声明 `legs` 含 `mcp` 或 `mcp_server` / `mcp_tool` 非空）。"""
    if spec is None:
        return False
    return bool(
        "mcp" in (getattr(spec, "legs", ()) or ())
        or getattr(spec, "mcp_server", "")
        or getattr(spec, "mcp_tool", "")
    )


def login_hints_map(rows: Rows = VENDOR_ROWS) -> dict[str, tuple[str, ...]]:
    """**出口表三**：登录痕迹表。

    **没登记的那家不在表里**（不是空元组）—— 调用方据此判「探不到」（``None``），
    不判「没登录」。这一条是这一族的老规矩，不许改。
    """
    return {row.id: row.login_hints for row in rows if row.offloadable and row.login_hints}


def resume_argv_map(rows: Rows = VENDOR_ROWS) -> dict[str, tuple[str, ...]]:
    """**出口表四**：回跳旗标表——**只有实测过的那几家**才有。

    没实测过的旗标不许照着别家的形状编一个——那会让主人点一下跳到别的地方去。
    """
    return {row.id: row.resume_argv for row in rows if row.offloadable and row.resume_argv}


def session_specs(rows: Rows = VENDOR_ROWS) -> dict[str, SessionSpec]:
    """会话读取那一张表（读法由它驱动，见 :class:`SessionSpec`）。

    次序照屏上现在的样子（Qoder、CodeBuddy、Marvis、Cursor、agy、OpenCode）。
    """
    specs = [row.session for row in rows if row.session]
    specs.sort(key=lambda spec: (spec.order, spec.vendor))
    return {spec.vendor: spec for spec in specs}


def login_probe_map(rows: Rows = VENDOR_ROWS) -> dict[str, tuple[str, ...]]:
    """各家自己那条「我登没登」的探针（空 = 没登记 ⇒ 探不到）。"""
    return {row.id: row.login_probe for row in rows if row.offloadable and row.login_probe}


def portable_fallbacks(rows: Rows = VENDOR_ROWS) -> dict[str, str]:
    """便携目录里的落点（这台机器上它不在 PATH 时用；别处没有就当没装）。"""
    return {row.binary_name: row.portable_fallback
            for row in rows if row.offloadable and row.portable_fallback}



def install_specs(rows: Rows = VENDOR_ROWS) -> dict[str, InstallSpec]:
    """**出口表五**：安装事实（一家怎么装）。

    用户 11-15 13:0x：「假设用户的是全新的电脑。只下了我们的 Plobi。用户第一次点配置的『+』的时候。
    没有下载就引导用户下载相关软件并引导登录。」⇒ 这一张表回答「怎么装它」；
    通道表回答「装好之后怎么把活交给它」。**两件事分开记**：
    派活腿没实测过的那些家，这一格照样有，但它们**不进通道表**。
    """
    return {row.id: row.install
            for row in rows if row.install.command or row.install.homepage}


def roster(rows: Rows = VENDOR_ROWS) -> tuple[str, ...]:
    """**屏上名册**：能派活的在前，其余（有官方下载页的候选）在后。

    屏上要能看见「还没接派活腿的那几家」——新用户第一次点「+」时，
    得能看见它们并拿到它们各自的下载引导。
    """
    ready = tuple(row.id for row in rows if row.offloadable)
    rest = tuple(row.id for row in rows
                 if not row.offloadable and (row.install.command or row.install.homepage))
    return ready + rest


def account_rules(rows: Rows = VENDOR_ROWS) -> dict[str, AccountRule]:
    """**出口表六**：多账号——每一族的账号清单从哪读。

    规矩在真源表那一行里（:class:`AccountRule`）；**账号本身在盘上**，
    由 ``plobi/delegation/external_accounts.py`` 按这里的规矩读出来。
    """
    return {row.id: row.accounts_rule for row in rows if row.accounts_rule}


def dispatch_legs(rows: Rows = VENDOR_ROWS) -> dict[str, tuple[str, ...]]:
    """出口表七：这一家**有哪几条腿**（``cli``／``acp``，可以有多条）。

    纯 ACP 客席（ACP 官方注册表收录、本机没有一条跑通的命令行腿的那一批）
    只有 ``acp``；codebuddy 两条都有（11-16 19:0x 主人拍板并存）。
    """
    return {row.id: row.legs for row in rows if row.offloadable and row.legs}


def prefer_legs(rows: Rows = VENDOR_ROWS) -> dict[str, str]:
    """出口表九：**不点名时**走哪一条腿（默认＝实测跑通过的那条）。"""
    return {row.id: (row.prefer_leg or row.legs[0])
            for row in rows if row.offloadable and row.legs}


def acp_mode_maps(rows: Rows = VENDOR_ROWS) -> dict[str, AcpModeMap]:
    """出口表八：ACP 那一腿的**档**怎么对。

    表里声明，代码不按厂商分叉（见 :class:`AcpModeMap`）。
    """
    return {row.id: row.acp_modes for row in rows if row.offloadable and row.acp_modes}


def vendor_row(vendor: str) -> Optional[VendorRow]:
    """认不出的一家 ⇒ ``None``，由调用方决定怎么报——不猜一个默认的。"""
    key = (vendor or "").strip().lower()
    for row in VENDOR_ROWS:
        if row.id == key:
            return row
    return None


EXTERNAL_AGENTS: dict[str, ExternalAgentSpec] = external_agent_specs()
OFFLOAD_CONTRACT: dict[str, VendorContract] = contract_map()
LOGIN_HINTS: dict[str, tuple[str, ...]] = login_hints_map()
RESUME_ARGV: dict[str, tuple[str, ...]] = resume_argv_map()
SESSION_SPECS: dict[str, SessionSpec] = session_specs()
LOGIN_PROBE_ARGV: dict[str, tuple[str, ...]] = login_probe_map()
PORTABLES_FALLBACK: dict[str, str] = portable_fallbacks()
INSTALL_SPECS: dict[str, InstallSpec] = install_specs()
ACCOUNT_RULES: dict[str, AccountRule] = account_rules()
DISPATCH_LEGS: dict[str, tuple[str, ...]] = dispatch_legs()
PREFER_LEGS: dict[str, str] = prefer_legs()
ACP_MODE_MAPS: dict[str, AcpModeMap] = acp_mode_maps()


# ── 落点解析（表里的候选怎么变成一条真路径）────────────────────────────────

_PLATFORM_TAGS = ("darwin", "linux", "win32", "other")


def _platform_ok(tag: str) -> bool:
    if not tag or tag not in _PLATFORM_TAGS:
        return True
    if tag == "other":
        return sys.platform != "darwin"
    return sys.platform == tag


def _expand_candidate(candidate: str) -> tuple[Optional[Path], bool]:
    """一条候选 ⇒ （路径，是不是环境变量指过来的）。

    路径为 ``None`` = 这一条在这台机器上不存在（环境变量没设之类）⇒ 跳过。
    """
    text = str(candidate or "").strip()
    if not text:
        return None, False
    tag = ""
    if ":" in text:
        head, _, rest = text.partition(":")
        if head in _PLATFORM_TAGS:
            tag, text = head, rest
    if not _platform_ok(tag):
        return None, False
    kind, _, value = text.partition(":")
    value = value.strip()
    base, _, rel = value.partition("|")
    rel = rel.strip()
    if kind == "env":
        raw = os.environ.get(base.strip(), "").strip()
        if not raw:
            return None, True
        path = Path(os.path.expanduser(raw))
    elif kind == "home":
        path = Path.home() / base.strip()
    elif kind == "xdg":
        raw = os.environ.get(base.strip(), "").strip()
        if not raw:
            return None, False
        path = Path(os.path.expanduser(raw))
    elif kind == "localappdata":
        raw = os.environ.get(base.strip(), "").strip()
        if not raw:
            return None, False
        path = Path(raw)
    elif kind == "appdata":
        raw = os.environ.get(base.strip(), "").strip()
        if not raw:
            return None, False
        path = Path(raw)
    elif kind == "literal":
        path = Path(base.strip())
    else:
        return None, False
    if rel:
        path = path / rel
    return path, kind == "env"



def resolve_candidate(candidate: str) -> Path:
    """把**一条**落点写法（``kind:value|rel``）解成一条真路径。

    :class:`PathRule` 解的是「一串候选里取一个」；账号清单那一族要的是
    **一个文件一个文件地解**（三个身份文件各读各的）⇒ 这里把单条那条拆出来用。
    """
    path, _ = _expand_candidate(candidate)
    return path if path is not None else Path("")


def resolve_path(rule: PathRule) -> Path:
    """按规矩给出一条真路径（表里写候选，这里定取法）。"""
    first: Optional[Path] = None
    for candidate in rule.candidates:
        path, is_env = _expand_candidate(candidate)
        if path is None:
            continue
        if first is None:
            first = path
        if rule.pick == "first":
            return path
        if rule.pick == "env-or-first-existing" and is_env:
            return path
        if path.exists():
            return path
    return first if first is not None else Path("")
