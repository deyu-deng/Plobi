# Guest 客席层：现状、真源归并与插件化路线

> 配套 `docs/provider-layer.md`。那份讲**额度聚合**（provider profile 与 key/oauth），这份讲**Guest 客席**（首席可以调用的外部 AI 会话）。两件事不同源、不同生命周期，别再混着叫"provider 层"。
>
> **收敛模型见 `docs/software-dual-plugin.md`**：一家软件最终是**两个插件**（`kind: model-provider` + `kind: guest-surface`），共享一个显式 `software_id`。本文第四节的目标结构只管客席那一个插件；只装它，主循环里没有这家模型的额度可用。别把本文当成一家的全部事实。

## 一、先分清楚：两件不同的事

| | 额度聚合（provider layer） | Guest 客席（本文件） |
|---|---|---|
| 是什么 | 一份凭证 + 一个 base_url，能换 token | 一个**外部 AI 软件**，有自己的会话、GUI、订阅额度 |
| 对象 | `plugins/model-providers/<name>/` 46 个 | 本机装的外部 AI 软件，38 家登记 + 若干未登记 |
| 怎么用 | HTTP 请求打过去 | 派活（CLI/ACP 子进程）、或操作它的 GUI（HID） |
| 失效方式 | 401 / 额度耗尽 | 版本改版导致焦点热键漂移、登录态过期、被反自动化 |
| 真源位置 | `plugins/model-providers/*/plugin.yaml` | `plugins/guests/*/plugin.yaml`（12-12 起；`VENDOR_ROWS` 只是派生出口） |

结论：**不要把客席塞进 provider profile。** 一家软件可以同时是"额度聚合对象"（有 API key）和"客席"（有桌面登录态），但那两行事实应该指向同一个软件身份，而不是互不认识。

## 二、曾经的漂移：一家软件的事实散在五处（已收敛）

盘点结果（`Code/` 下，按软件名交叉比对；★ 标的是已经被插件吃掉的落点）：

| 事实 | 落点 | 覆盖 | 形态 |
|---|---|---|---|
| 通道/派活/登录/回跳/装法 ★ | `plugins/guests/<id>/plugin.yaml` 的 `guest:` 段 | **50 家** | 声明式 yaml → `VendorRow` |
| 通道选哪条（hid/bezel/local） ★ | `plugins/guests/<id>/plugin.yaml` 的 `route:` 段 | 每家有自己一条 | 声明式 yaml → `ROUTE_TABLE` |
| GUI 操作脚本 | `plugins/plobi-core/lib/hid/adapters/` 的内置三份 + 插件点名 | 3 个（cursor/marvis/browser） | `SurfaceAdapter` ABC；cursor 由插件 `hid_adapter:` 点名 |
| 协议/CLI 腿实现 | `providers/hub/providers/apps/` | 7 个 | 目录发现 + `PROVIDER_CLASSES` 硬编码注册（**仍在此，属执行层**） |
| 额度 profile 声明 ★ | `plugins/model-providers/*/plugin.yaml` | 46 个 | 声明式 yaml；与客席清单靠 `software_id` 互认 |

派生出的具体病症（12-12 之前读代码看到的；1、4、5 已按插件化修掉，2、3 见下）：

1. ~~**同一家软件的 `cursor` 在四处有身份证**~~（已修）：`compute_router.RULES` 说"主 hid、回退 bezel"，`hid/adapters/cursor.py` 给一份 `ctrl+i` 脚本，`providers/hub/providers/apps/cursor/` 有一份协议腿，`vendor_registry` 又有一行 `offloadable=False`。四份说法没有共同真源，改一处必然漂。
2. **`RULES` 里的 `workbuddy` 与 `antigravity` 写着「走 bezel」，但两边都没实现**：`providers/hub/providers/apps/` 下没有 `workbuddy`，`hid/adapters/` 也没有。路由表在承诺一个不存在的通道。
3. **`compute_router` 的 `master: local` 不是软件**，是首席自己 —— 混在同一张表里当 surface，语义不纯。
4. ~~**`hid/adapters/__init__.py` 的 `_ADAPTERS` 是硬编码 dict**~~（已修）：cursor 改由插件 `hid_adapter:` 点名，`_ADAPTERS` 只剩 marvis/browser 两个内置。
5. **`vendor_registry` 的 `offloadable=False` 被误解成"没做完"**：注释明写 Marvis、Cursor 是"有自己的会话，但没接成外包目标"——这是**设计状态**，不是欠账。插件化时不许顺手"修好"它。

## 三、已经有的地基（不要重写，要升格）

`agent/vendor_registry.py`（2573 行）头部是用户 11-15 的原话：

> 「所以你有没有做到一个统一的拓展性强入口。不要硬编码提供商。然后以后在一个地方添加一个 provider 多处直接同步。」

它已经把这件事做了 70%：

- `VENDOR_ROWS` 一行一家，`VendorRow` 装下这一家特有的事实：`binary_name`、`command_env`、`install`、`permission_modes` / `default_permission_mode` / `skip_flag`、`login_argv` / `login_probe` / `login_hints`、`acp_registry_id` / `acp_args` / `acp_command` / `acp_env` / `direct_egress`、`legs` / `prefer_leg`、`offloadable`、`portable_fallback`、`resume_argv`、会话存储映射。
- **四张出口表由它派生**：`EXTERNAL_AGENTS`（通道 + 名册）、`LOGIN_HINTS`、`RESUME_ARGV`、`OFFLOAD_CONTRACT`。
- 有**性质测试**钉住："加一行 ⇒ 四张出口表全都长出这一家"（`tests/plobi/test_vendor_registry.py`）。

所以本层的动作是**升格 + 收编**，不是另起一套：

> 把 `VENDOR_ROWS` 从 `agent/` 下的 Python 表，提到宿主顶层 `providers/guest/`，并把它的**数据源**从 dataclass 改成**插件目录**；同时把 `compute_router.RULES`、`hid/adapters`、`bezel/providers/apps` 三处硬编码收编成同一份插件声明的派生出口。

## 四、已落地的结构（12-12）

```
Code/plugins/guests/<id>/                        ← 每个外部软件 = 一个客席插件目录（50 份）
└── plugin.yaml                                  ← 唯一真源：身份、装法、腿、路由、HID 适配器、会话库

Code/agent/guest_plugins.py                      ← 客席插件加载层：kind: guest-surface 的持有者
Code/agent/vendor_registry.py                    ← 只剩 dataclass 契约与派生出口表；VENDOR_ROWS 由插件长出
Code/plugins/plobi-core/lib/compute_router.py    ← BASE_RULES + guest_rules()
Code/plugins/plobi-core/lib/hid/adapters/__init__.py ← BASE_ADAPTERS + guest_hid_adapters()
```

一份清单长这样（`plugins/guests/cursor/plugin.yaml` 节选）：

```yaml
name: cursor-guest
display_name: pluginNames.guests-cursor
kind: guest-surface
software_id: cursor                 # 与额度插件 plugins/model-providers/cursor 的唯一互认键
order: 3                            # 客席屏名册顺序（＝搬进插件之前那一行的位置）
route:
  surface: cursor
  path: hid
  reason: Cursor 有 HID 适配器，直接点它的界面
  fallback: bezel
hid_surface: cursor
hid_adapter: cursor:CursorAdapter
guest:                              # 这一家的 VendorRow 事实，字段名与 dataclass 逐字一致
  id: cursor
  offloadable: false                # 设计状态，不是欠账
  install: {command: ..., homepage: ..., binary: agent, verified: true}
  session: {vendor: cursor, shape: sqlite-kv-json, db_rule: {...}, ...}
```

两个加载层各管一半，互不 import：

| 层 | 读什么 | 长出什么 |
|---|---|---|
| `agent/guest_plugins.py` | `plugins/guests/*/plugin.yaml` 的 `guest:` 段 | `VENDOR_ROWS`（按 `order` 排序） |
| `providers/__init__.py` | `plugins/model-providers/*/plugin.yaml` 的 `software_id` | provider 身份（`plugins/model-providers/cursor/`） |

派生出的**六张出口表**，全部由插件长出来，宿主不再有第二处名单：

| 出口表 | 今天的实现 | 消费方 |
|---|---|---|
| `EXTERNAL_AGENTS` | `vendor_registry` 由 `VENDOR_ROWS` 派生 | 通道表、屏上名册 |
| `LOGIN_HINTS` | 同上 | `tools/offload_tools.py` |
| `RESUME_ARGV` | 同上 | 控制台 `OFFLOAD_RESUME_ARGV` |
| `OFFLOAD_CONTRACT` | 同上 | `plobi/delegation/offload_contract.py` |
| `ROUTE_TABLE` | `compute_router.route_table()` = `BASE_RULES` + `guest_route_table()` | `plugins/plobi-core/lib/compute_router.py` |
| `HID_ADAPTERS` | `hid/adapters.list_adapters()` = `BASE_ADAPTERS` + `guest_hid_adapters()` | `hid` 派发 |

**关掉一张清单，它就该从这六张表里一起消失**（`plugins.disabled` 里的名字命中
`key` / `name` / `software_id` 任一即算关）。插件重扫时 `plobi_cli/plugins.py`
的 `reload_plugins()` 会把这四层缓存一起清掉：`forget_guest_plugins()`、
`offload_surface.forget_rows_cache()`、`forget_route_table()`、`forget_adapters()`，
外加额度侧的 `refresh_plugin_provider_registry()`。

## 五、落地状态

| 阶段 | 内容 | 状态 |
|---|---|---|
| G0 | 盘点固化，写出本文 | 完成（12-11） |
| G1 | 客席事实从 `VENDOR_ROWS` 硬编码搬进 `plugins/guests/*/plugin.yaml`（50 家） | **完成**：`VENDOR_ROWS` 与搬迁前逐字段相等，`rows=50 roster=48` |
| G2 | 加载层 `agent/guest_plugins.py`，含缓存、`extra_roots`、`enabled`、禁用判据 | **完成** |
| G3 | `compute_router` 与 `hid/adapters` 改读插件声明；`master` 不再进 surface 表 | **完成**：`browser/cursor/marvis` 三条 surface 逐项等价 |
| G4 | 额度侧 `plugins/model-providers/cursor/`，`providers/hub_software.py` 尊重插件认领 | **完成**：provider 数 74 不变，`/v1/models` 字段一致 |
| G5 | bezel 协议腿收编、`BEZEL_API_KEY` 改名 | **未做**：依赖 provider-layer 阶段 4/5；bezel 今天仍是 cursor 协议腿的执行实现，「这一家是谁」已不在 bezel |

还剩的活（不是本轮范围，但别忘）：

1. `providers/hub/providers/apps/` 仍是那几家的协议腿执行实现。它持有的是**执行**（gRPC 信封、
   凭据刷新），不是**身份**（谁、怎么装、有几条腿）——身份已经在插件里。G5 之前，
   同一家会同时出现在 `plugins/guests/<id>/` 与 `bezel/providers/apps/<id>/`，
   但两者的职责边界已经写清，不再是两份互相打架的名单。
2. `providers/hub_software.py` 的 `HUB_SOFTWARE` 仍由 `providers/apps/magpie/providers.yaml` 生成。
   它是「哪些家在网关后面」的执行层镜像，不是客席名册，暂不收口。

## 六、这一层最容易踩的四条

1. **`offloadable=False` 不是欠账**。Marvis、Cursor 只读会话、不进派活通道，是 11-16 拍板的设计状态。插件化照搬这个值，不许"顺手接上去"。
2. **未实测的旗标不许编**。`resume_argv`、`acp_args`、`permission_modes` 这些格子，没实测就留空或留 `NO_RESUME_FLAG`，比编一个看起来合理的值安全。
3. **一家两档不许共用名单**。CodeBuddy 是 `bypassPermissions`、Qoder 是 `bypass_permissions`，拼写不是一套。插件化后每家自带自己的 `permission_modes`，谁也不许拿别人的名单校验。
4. **路由表承诺的通道必须真存在**。今天 `RULES` 里 `workbuddy`/`antigravity` 写着走 bezel 而 bezel 下没有对应实现——插件化时用性质测试钉住："`route` 里点名的每条腿，`legs` 段必须有对应声明"，否则加载时就红。

---

## 附：50 家登记名单（`plugins/guests/` 目录清单，即客席屏名册顺序）

marvis, cursor, qoder-cn, amp, iflow, aider, goose, crush, droid, agoragentic, auggie, autohand, bob, cortex-code, corust, crow-cli, deepagents, devin, dimcode, dirac, fast-agent, glm, grok, harn, junie, kimchi, kimi, kimi-code, minion-code, vibe, muse-code, nova, pi, poolside, sigit, stakpak, vtcode, deveco

其中**同时有 HID 腿**的：`marvis`、`cursor`（+ `browser` 不是登记软件，是通道）。
其中**bezel 有协议腿实现**的：`antigravity`、`claude_code`、`codex`、`cursor`、`magpie`、`marvis`、`opencode`。
`antigravity`、`claude_code`、`codex`、`opencode`、`magpie` **不在** 50 家客席名册里 —— 它们只有 bezel 协议腿、没有客席登记行。要不要给它们补一张客席清单，取决于「首席能不能指挥它们的会话」，而不是「bezel 里有没有它们的腿」。
