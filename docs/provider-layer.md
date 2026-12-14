---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: 67e28a0cadea4c0368daeffdef023791_4e8b3ce6f5e711f1b0d9525400dc9a98
    ReservedCode1: 9Bi8BC3WyVE37YP01sGdvq3fotJc1RjWPVoCPWUUmzaL82ZB0qhLuJeaVlBycTxG6SxBArV8Qb8abuip+HuorrN9graH7+AQGQfOejAy/rYjYkWa+72Ez9GbZvDLqEqK46fe8XA0cRI99H087EmxyVDg1bK+v3BEyS+T7vb7GHqVpRopfO4XyBIG7FY=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: 67e28a0cadea4c0368daeffdef023791_4e8b3ce6f5e711f1b0d9525400dc9a98
    ReservedCode2: 9Bi8BC3WyVE37YP01sGdvq3fotJc1RjWPVoCPWUUmzaL82ZB0qhLuJeaVlBycTxG6SxBArV8Qb8abuip+HuorrN9graH7+AQGQfOejAy/rYjYkWa+72Ez9GbZvDLqEqK46fe8XA0cRI99H087EmxyVDg1bK+v3BEyS+T7vb7GHqVpRopfO4XyBIG7FY=
---

# Provider 层：现状、拆骨与退役路线

> 2026-12-12 立。目标：把 bezel 里值得留的能力升格到宿主顶层，其余在不影响功能的前提下删干净。
>
> ⚠️ **本文只管「额度聚合」那一半**（provider profile、API Key / OAuth、模型路由）。
> **Guest 客席（首席可调用的外部 AI 会话）不在本文范围**，见 [`docs/guest-layer.md`](guest-layer.md)——
> 那是另一套事实（外部软件的 GUI/CLI/ACP 腿、桌面登录态、派活契约），真源是 `VENDOR_ROWS` 而非 provider profile。
>
> 🟢 **现状（2026-12-13）：本文的计划已执行完毕。** 网关包整树搬到 `Code/providers/hub/`，
> 执行层底座在 `Code/providers/runtime/`，`Code/bezel/` 目录已删除。启动命令是
> `python -m providers.hub start`，配置是 `providers/hub/config.yaml`。
> 下面第一、二章描述的是**拆骨前**的形态（当时 `Code/bezel/bezel/` 还在、还有独立 venv），
> 保留原文是为了让阶段记录能对上当时的实测，不要照着它找今天的路径。

---

## 一、现状：两层 provider，两个地方

Plobi 现在有两套互不相识的 provider 概念，物理上也不在一处。

| 层 | 位置 | 回答的问题 | 形态 | 消费方 |
|---|---|---|---|---|
| 声明层 | `Code/providers/`（宿主顶层，已存在） | 这家 provider **是什么** | `ProviderProfile` dataclass，实体是 `plugins/model-providers/<name>/plugin.yaml` | `plobi_cli/auth.py`、`plobi_cli/models.py`、`doctor.py`、`runtime_provider.py`、`agent/transports/*` |
| 执行层 | `Code/bezel/bezel/`（独立子项目） | **怎么**跟这家 provider 说话 | `Provider` ABC + 具体 adapter（管凭据、配额、健康、冷却、请求构造） | bezel 自己的 HTTP 面 → 宿主经 `127.0.0.1:8000` 调用 |

**结论：不是新建一个 provider 层，是把执行层从 bezel 里搬进宿主顶层的 `providers/`，bezel 退役。**

---

## 二、运行拓扑与硬约束

```
宿主 Python (plobi/*)  ──HTTP──▶  bezel sidecar (127.0.0.1:8000)  ──▶  magpie (127.0.0.1:50384)
宿主 Electron (main.ts) ─HTTP──▶  bezel sidecar                        └─▶ 各腿 CLI
```

迁移必须尊重的四条约束：

1. **bezel 有独立 pyproject + 独立 `.venv`**。开发态跑 `bezel/.venv` 时**看不见**宿主 `providers`、`plobi_cli` 包（已实测 `ModuleNotFoundError`）。
2. **运行态两者同 venv**。`D:\Data\AppData\Plobi\plobi-agent\` 下 `bezel/`、`plobi/`、`providers/` 平级，靠 `__editable__.plobi_agent-0.3.3.pth` 指向该根目录，所以运行态 `import providers` 可行。
3. **Electron 侧 107 处引用 `bezel`**，直接打 8000 端口。HTTP 契约不变 = TS 侧零改动。
4. **打包按首层目录收集**，`apps/desktop/scripts/collect-backend-bundle.mjs` 决定哪些目录进包。

推论：迁移期间 bezel 必须继续以 HTTP sidecar 形态存在，只是内部实现逐步换成宿主包。

---

## 三、bezel 存量分类（52 个 .py / 531 KB）

### 已删（本轮，10641 行）

| 路径 | 内容 | 依据 |
|---|---|---|
| `bezel/bezel/providers/apps/_archive/` | 20 个文件、九条退役腿实现 | 11-20 已退场，配置零启用 |
| `bezel/tests/_archive_legsource/` | 14 个测试文件 | 随腿退役 |
| `bezel/tests/test_archive_is_inert.py` | 守护"归档必须惰性" | 守护对象已不存在 |
| `apps/.../collect-backend-bundle.mjs` 排除项 | `_archive` / `_archive_legsource` | 目录已不存在 |

### 必须保留（执行层真源）

| 模块 | 体积 | 职责 |
|---|---|---|
| `registry.py` | 40.7 KB | provider 注册 + 模型路由，执行层的真源 |
| `providers/base.py` | 15.2 KB | `Provider` ABC、`Account`、`Credential`、`Capabilities`、`UpstreamError` |
| `providers/cli.py` | 24.6 KB | spawn-CLI 腿的公共基类 |
| `providers/apps/magpie/` | 94.2 KB | **唯一在役腿**，含名册真源 `providers.yaml` |
| `main.py` | 39.5 KB | OpenAI 兼容 HTTP 面（契约锚点） |
| `scheduler.py` | 12.7 KB | 跨腿故障转移 |
| `model_health.py` / `leg_cooldown.py` | — | 健康与冷却 |
| `tokens/`（vault/manager/desktop_stores） | — | 凭据管理 |
| `config.py` | — | 配置加载 |
| `authflow.py` + `login_ledger.py` | — | 登录流程与账本 |
| `acp.py` + `providers/acp.py` | — | ACP 协议 |
| `apicompat.py` | 15.5 KB | **裁定 45：预留格式桥，必须惰性**。零引用是设计意图，不是死码 |

> `apicompat.py` 本轮曾误删，被 `test_module_is_inert_nothing_in_the_gateway_imports_it_yet` 拦下并恢复。删它之前先读那条测试。

### 待删候选（配置零启用 + 宿主零引用，需先做名称污染核查）

| 腿 | 目录 | 宿主侧 leg 名引用 |
|---|---|---|
| `codex_cli` | `providers/apps/codex/` 9.8 KB | 0 |
| `claude_code_cli` | `providers/apps/claude_code/` 6.9 KB | 1（`plobi_cli/web_server.py`） |
| `marvis_cli` / `marvis_gui` | `providers/apps/marvis/` 2.1 KB | 0 |

**注意 `cursor` 不能盲删**：宿主 8 个文件出现 `cursor` 字符串，但多数指 Cursor 这个桌面应用本身（`workspace-apps.ts`、`hid/adapters/cursor.py`），不是 bezel provider 名。删前必须逐点确认。

`antigravity_cli` / `opencode_cli` 宿主零引用，但 `registry.py` 注释称"在用"，与实测矛盾——需向用户确认后再动。

---

## 四、目标结构

```
Code/providers/                  ← 宿主顶层，唯一 provider 层
├── profile/                     ← 声明层：这家 provider 是什么（现有内容下沉）
│   ├── base.py                  ProviderProfile
│   └── __init__.py              Registry
├── runtime/                     ← 执行层：怎么跟它说话（从 bezel 搬入）
│   ├── base.py                  Provider ABC / Account / Credential
│   ├── registry.py              腿注册 + 模型路由
│   ├── health.py                model_health + leg_cooldown
│   ├── tokens/                  vault / manager / desktop_stores
│   └── legs/                    magpie（及保留的 CLI 腿）
├── hub_software.py              ProviderGroup（现有）
└── README.md

Code/bezel/                      ← 退役为 HTTP 薄壳，最终消失
└── bezel/main.py                仅剩 create_app()，内部 from providers.runtime import ...
```

---

## 五、分阶段路线

每阶段独立可验证，测试不绿不进下一阶段。

**阶段 0（本轮完成）**：删真死码 + 清理引用 + 全量测试验证。
- 结果：43 文件、+8 / −10641 行，bezel 264 项测试全绿。

**阶段 1（完成）**：立 `providers/runtime/`，搬零依赖底座。
- 搬 `base.py` + `leg_cooldown.py`（前者只依赖后者，二者只依赖 stdlib + httpx）。
- `bezel/bezel/providers/base.py` 改为从 `providers.runtime.base` re-export。
- 开发态解锁：`bezel/pyproject.toml` 的 `[tool.pytest.ini_options]` 加 `pythonpath = [".."]`。
- 验收：以**默认值**（不带 provider 参数）跑 bezel 264 项测试，全绿。
- 结果：`providers/runtime/` 三文件落地，bezel 侧两个转发层转发的是**同一个对象**
  （`bezel.providers.base.Provider is providers.runtime.base.Provider`），264 项全绿。
- 踩到的坑：`bezel/bezel/providers/` 这个内层包会遮蔽宿主的 `providers`。兜底模块
  `bezel/bezel/_hostpath.py` 因此**锚定 `providers/runtime/__init__.py`**（而不是
  `providers/__init__.py`）来区分两棵树——锚错了就会把内层包当成宿主。

**阶段 2a（完成）：名册真源归位。**
- `providers.yaml` 从 `bezel/bezel/providers/apps/magpie/` 搬到
  `providers/apps/magpie/`，旧位置删除；`providers/apps/` 就是摘壳后 magpie 腿的终点，
  数据先到、实现后到，路径只变一次。
- 新增 `providers/roster.py`：`magpie_roster_path()` 是唯一出口，**宿主优先、老位置兜底**。
  兜底不是摆设：漏拷 assets 时它让 magpie 还能认出卡片，而不是整条腿 import 期就炸。
- 改 4 处引用：`api.py` 的 `PROVIDERS_FILE`、`scripts/gen_hub_software.py` 的
  `ROSTER_PATH` 与生成标记、`scripts/plobi/check_magpie_providers.py` 的 `TABLE`、
  `tests/plobi_cli/test_hub_software_roster.py` 的 `ROSTER`。
- `providers/hub_software.py` 的生成块随之重写（标记里的真源路径变了）。
- 验收：`gen_hub_software.py --check` 通过；名册测试 11 项、`test_bezel_catalog_row`
  9 项全绿；bezel 264 项全绿；`api.PROVIDERS_FILE` 实测指向宿主那份。

**阶段 2b（完成）：`registry.py` 搬入 `providers/runtime/`，类表改成注册表。**
- 原计划与 2a 同期搬，实测**搬不动**，两个反向依赖：
  - `registry.py` 顶层 `from . import model_health` —— `model_health` 属阶段 3；
  - `PROVIDER_CLASSES` 直接 import 8 个腿类（`cursor` / `antigravity_cli` /
    `codex_cli` / `claude_code_cli` / `opencode_cli` / `marvis_cli` / `marvis_gui` /
    `magpie`）+ `mock` —— 腿实现属阶段 5。
  宿主包 import 执行层内部模块，方向正好是反的；强行搬只会把寄生关系写进宿主。
- **拆法：表与装表的人分开。** 新增 `providers/runtime/legs.py`：
  - `PROVIDER_CLASSES: dict[str, type[Provider]]` 是**同一个 dict 对象**在宿主与
    组合根之间共享，不是快照 —— 注册即时可见，
    `bezel.registry.PROVIDER_CLASSES is providers.runtime.legs.PROVIDER_CLASSES`
    实测 True。因此 `Registry.build()` 里 `PROVIDER_CLASSES[name](...)` 那两行
    一个字都不用改。
  - `_TRANSPORTS` 单开一张：`transport: acp` 是「这条腿能接我们的工具」的开关，
    不是一条可选产品通道，混进腿清单会被 UI 当成能启用的东西。取值走
    `transport_class(name)`，先 transport 表后回落腿表。
  - `_PARTS` 第三张：`Registry._expand_magpie_providers()` 要现场造
    `MagpieProviderLeg`，那是内部构件，同样不该进可选腿清单。
- 宿主 `providers/runtime/registry.py`：删掉 17 行类表字面量、9 条腿 import 与
  `acp` import，`AcpProvider(...)` 两处（`build` 与 `enable_leg`）改
  `transport_class("acp")(...)`，`MagpieProviderLeg(...)` 一处改
  `part("magpie_leg")(...)`。搬完宿主侧对腿名的引用计数全 0。
- `bezel/bezel/registry.py` 退为**组合根**（2745 B）：先 `ensure_host_on_path()`，
  import 9 条腿 + `AcpProvider` + `MagpieProviderLeg`，`register_transport("acp")`、
  `register_part("magpie_leg")`、9 次 `register_leg()`，最后
  `sys.modules[__name__] = providers.runtime.registry`。
  顺序是关键：**装腿在换模块对象之前**，所以任何 `import bezel.registry` 都自带
  全套腿，老写法 `from .registry import Registry, PROVIDER_CLASSES` 一行不用改。
- 验收：`bezel.registry` 与 `providers.runtime.registry` 的 `Registry` / `spec_for` /
  `detect_installed` / `ADAPTED_APPS` 全同一，腿 9 条齐、
  `transport_class("acp")` 与 `part("magpie_leg")` 指回 bezel 实现；
  bezel 264 项全绿（41.5 s，0 F/E）；宿主 `test_principal_route_tools_capable`
  2 项、`test_bezel_catalog_row` 9 项、`test_vendor_registry` 33 项全绿。
- 与「一家软件两个插件、各自装各自开关」同向：阶段 5 摘壳时把这份装腿清单改由
  插件系统声明，组合根跟着删掉，`providers/runtime/legs.py` 原地不动。
- 依赖顺序因此变为：阶段 3a（健康/凭据）→ 阶段 2b（注册表化 + 搬 registry）→
  阶段 3b（authflow）→ 阶段 4/5。

**阶段 3a（完成）：搬凭据与健康底座。**
- 搬入 `providers/runtime/` 四组：`model_health.py`、`login_ledger.py`、
  `tokens/`（`vault.py` / `manager.py` / `desktop_stores.py`）、`scheduler.py`。
  搬之前先确认依赖方向：`model_health` 与 `login_ledger` 纯 stdlib；
  `tokens/vault.py` 与 `tokens/desktop_stores.py` 无相对导入；`tokens/manager.py`
  只依赖 `..providers.base`（改写成 `..base`）；`scheduler.py` 依赖 `model_health`
  + `tokens.manager` + `providers.base`，三者那时都已落在 `providers/runtime/` 里。
  顺序因此是「先纯 stdlib → 再 tokens → 最后 scheduler」，不能一把梭。
- 旧位置一律改成**同一模块对象**的转发层（`sys.modules[__name__] = _impl`），
  不是符号级 re-export。实测：`bezel.model_health is providers.runtime.model_health`、
  `bezel.login_ledger is …`、`bezel.tokens is providers.runtime.tokens`、
  `bezel.tokens.manager is …`、`bezel.scheduler is providers.runtime.scheduler`
  全部 True，`TokenManager` / `Health` / `Scheduler` / `Provider` 类对象也同一。
  顺带把阶段 1 的 `leg_cooldown` 从符号转发升级成模块转发（那时只保证了函数对象同一，
  模块对象仍是两个），四个入口现在统一。
- **踩到的坑（包转发比单模块转发多一步）**：`bezel/bezel/tokens/__init__.py` 单换
  包对象不够。包对象换成宿主包后 `__path__` 也指向宿主目录，而
  `bezel.tokens.manager` 并不在 `sys.modules` 里，Python 就拿同一份源码按旧名重新
  加载一次，于是 `from ..base import …` 被解析成 `bezel.base`，直接
  `ModuleNotFoundError`。修法：`__init__.py` 里先把 `vault` / `desktop_stores` /
  `manager` 按 `f"{__name__}.{sub}"` **显式预注册**，再换包对象。以后搬任何**包**
  都照这个写法，搬单个 `.py` 才可以直接换。
- 依赖核对：宿主 `pyproject.toml` 已有 `cryptography==50.0.0`（vault 要用）；
  `keyring` 在 `vault.py` 里是 try/except 可选导入，`backend="auto"` 时拿不到就退回
  file backend，所以**不新增硬依赖**，bezel 侧 `vault` extra 保持原样。
- 验收：bezel 264 项全绿——搬 `tokens/` 后跑一遍（264/0 F/E）、搬 `scheduler.py`
  后再跑一遍（264/0 F/E）；宿主侧 `test_vendor_registry` 34、`test_plugin_discovery`
  5、`test_offload_contract` 18、`test_principal_route_tools_capable` 3、
  `test_bezel_catalog_row` 10、provider identity 14、provider groups 11、
  offload settings surface 18，全绿。
- **纠正一条当初写错的验收条件**：原计划写「`plobi_cli/auth.py` 的凭据解析路径改读
  `providers.runtime`」——实测 `plobi_cli/auth.py`（1084 行）根本不 import bezel，
  它自带一套凭据解析（`resolve_*_runtime_credentials`），与 bezel `tokens/` 无关。
  这条不存在，也不需要做，留着只会变成一条永远验不了的假验收。

**阶段 3b（完成）：`authflow.py` 搬入 `providers/runtime/`。**
- 它（745 行）的依赖只有两条：`from . import login_ledger` 与
  `from .registry import ADAPTED_APPS, detect_installed, spec_for`。这两样在 2b 与
  3a 之后都躺在 `providers/runtime/` 里，且模块名相对路径一字不差，所以**原文照搬，
  import 一行没改**（33 677 B）。
- 旧位置 `bezel/bezel/authflow.py` 改成转发层（670 B）：`ensure_host_on_path()` →
  `from providers.runtime import authflow as _impl` → 换 `sys.modules`。
- 57 处引用全是 `authflow.xxx` 属性访问，转发后自动指向同一模块；`test_authflow.py`
  的 `monkeypatch.setattr(authflow, "_resolve_binary", …)` 与
  `monkeypatch.setattr(authflow.webbrowser, "open", …)` 改的也是真源模块属性，
  所以仍生效。
- 验收：bezel 264 项全绿（49.9 s，0 F/E）。

- 至此 `providers/runtime/` 已收齐：`base.py` / `providers.py` / `leg_cooldown.py` /
  `model_health.py` / `login_ledger.py` / `tokens/` / `scheduler.py` / `registry.py` /
  `legs.py` / `authflow.py`。bezel 侧对应位置全部是转发层。

**阶段 4：bezel 摘壳。✅ 12-13 完成（源码层）**

- `Code/bezel/bezel/` 整树 `git mv` 到 `Code/providers/hub/`。搬家后包内相对 import 一条没改
  ——同一个包名换了父目录，`from .config import load` 照旧成立；只有跨包引用才需要动。
- 启动契约换掉：
  - `python -m bezel start` → `python -m providers.hub start`（`__main__.py` + `cli.py`）；
  - `cli.py` 里 uvicorn 目标改为 `"providers.hub.main:app"`；`argparse` 的 `prog` 从 `bezel`
    改为 `providers.hub`，否则 `--help` 还在教一个已经不存在的命令。
- `scripts/plobi/bezel_start.ps1`（文件名保留，安装链与两个测试按名引用它）：
  - `$quotaHubDir` 从 `Code/bezel` 改为 `Code/providers/hub`，**但 cwd 改成 `$repoRoot`**——
    `-m providers.hub` 要求 cwd 是 `providers` 的父目录；在包目录里跑会先把 `providers`
    解析成 `providers.hub` 自己，直接 `ModuleNotFoundError`；
  - `-Recycle` 的命令行匹配同时认 `*providers.hub start*` 和旧的 `*bezel start*`，
    否则升级后第一次 recycle 杀不掉上一个版本的进程；
  - `Resolve-BezelPython` 本来就取 `$repoRoot\.venv`，与删掉的 `bezel/.venv` 无关，未动。
- 默认配置模板 `electron/bezel-config.default.yaml` → `electron/hub-config.default.yaml`，
  `package.json` 的 `extraResources` 与 `main.ts` 三处候选路径同步；启动日志里的
  `no default bezel config template found` 一并改口径。
- 解释器探针 `bezelRuntimeImportProbe()` 返回 `import providers.hub.cli`，`-m` 侧改为
  `-m providers.hub --help`，`@param opts.cwd` 从 "the bezel checkout" 改为 import root。
- **没有做 `create_app()` 工厂**（原计划"`main.py` 只留 `create_app()`"）：uvicorn 的 target
  是模块级 `providers.hub.main:app`，工厂化要同步改 `factory=True` 和测试里几十处
  `main.app` 引用，换来的只是"能造第二个实例"——没人需要。模块级 app 是历史形态，
  import 阶段只构造 FastAPI 对象、不读配置不起网络，`create_app` 属于为对称而对称。

**阶段 5：删壳。✅ 12-13 完成（源码层；运行体未验证）**

- `Code/bezel/` 整目录删除，包括独立 `.venv`、`pyproject.toml`、`config.yaml`。
  内容去向：`bezel/bezel/` → `providers/hub/`；`bezel/tests/` → `tests/hub/`；
  `bezel/tools/` → `scripts/hub/`；`bezel/docs/` → `docs/hub/`；
  `pyproject.toml` 的 `[tool.ruff]` / `[tool.mypy]` 拆成包内 `ruff.toml` / `mypy.ini`。
- 凭据名：**正式名已是 `PLOBI_PROVIDER_KEY`**，排在取值阶梯第一位；旧名
  `BEZEL_API_KEY` / `PLOBI_BEZEL_API_KEY` 作为兼容回退**保留在后**，不是没改完。
  三处必须同名同序，缺一处就是 11-19 那次"key 配了却 401"的重演：
  - `apps/desktop/electron/main.ts` → `productQuotaApiKey()`；
  - `apps/desktop/electron/bezel-key-reconcile.ts` → `ENV_ORDER`；
  - `plobi/agents/registry.py` → `BEZEL_KEY_ENV_VARS`。
  保留旧名的理由：`D:\Software\Plobi` 那份安装版的环境里写死的就是旧名，纯删会让
  "配了 key 还 401"原地复活；等下一次打包出来的安装版不再写旧名之后，再单独一次删干净。
- 全仓路径/命令口径清理：源码注释、`tests/hub`、`docs/hub` 里的 `bezel/bezel/`、
  `bezel/config.yaml`、`bezel/tests/`、`bezel/tools/` 全部指向新位置；历史设计文档
  （`ANTIGRAVITY_*`、`CURSOR_INTEGRATION`、`GUI_AUTOMATION`）只加一行旧路径声明，不改正文。
- **没做的**：打包、覆盖安装、安装版运行态验证（12-13 用户明确排除）。所以本文
  第二章"必须做运行态验证"这条红线**尚未兑现**——源码层只验到
  `import providers.hub.main` / 路由表 / 368 项 pytest / 前端 23 项 electron 测试，
  真·运行体验证要等下个安装包。**

**阶段 6（待办，下一轮打包后）**
- 打包安装 → 经 UI 实际切一次模型 → 用 7890 抓包确认 `provider`/`base_url`/`Authorization`
  三个字段都落在新名字上 → 通过后删掉 `BEZEL_API_KEY` / `PLOBI_BEZEL_API_KEY` 两个回退项。

---

## 六、两条不能忘的教训

1. **静态配置核验不足**。502 根因是 `127.0.0.1:8000` 不匹配 `geosite:cn` 落入 `MATCH`，经 7890 出美国节点导致空 body；401 根因是切模型只换 `model` 字符串未换 `provider`。迁移后必须核验运行态请求的真实 `provider`/`base_url`。
2. **假绿零容忍**。Python 直连 8000 得 200 不算验证通过。开关亮 = 保证可用，失效必须显式提示。
*（内容由AI生成，仅供参考）*
