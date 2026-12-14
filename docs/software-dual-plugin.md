---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: 67e28a0cadea4c0368daeffdef023791_730dcb38f5ec11f1b0d9525400dc9a98
    ReservedCode1: sOEYKltlb0vfg2FanDPm0zwtzznm/uw5SzMA1P+vEnGSu4xm6HalRwvE0hgDUQSGhnBoNUOGPvoR9/Z66AOjUNA2DccN9ahdal1PTobwfQ/E5MvrGDNMQTFAt8qkzuDBghhP2Xbc4jvJiKRurMmCoLsKy18qp/SQ0omPaQ8Zo+FKUf6rzc7a+0ekZRY=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: 67e28a0cadea4c0368daeffdef023791_730dcb38f5ec11f1b0d9525400dc9a98
    ReservedCode2: sOEYKltlb0vfg2FanDPm0zwtzznm/uw5SzMA1P+vEnGSu4xm6HalRwvE0hgDUQSGhnBoNUOGPvoR9/Z66AOjUNA2DccN9ahdal1PTobwfQ/E5MvrGDNMQTFAt8qkzuDBghhP2Xbc4jvJiKRurMmCoLsKy18qp/SQ0omPaQ8Zo+FKUf6rzc7a+0ekZRY=
---

# 一家软件 = 两个插件：额度插件 + 客席插件（已落地）

> 本文回答一个问题：能不能把「额度聚合」和「Guest 客席」收敛成同一软件身份下的
> 两个协作插件？答案是能 —— 而且 12-12 已经落完，Cursor 是第一个走通的实例，
> 其余 49 家客席也一并搬进了插件目录。
>
> 范围：本文只定义「一家软件拆成两个插件」这个模型本身与它的落地台账。
> 额度层现有细节见 `docs/provider-layer.md`，客席层细节见 `docs/guest-layer.md`。

---

## 一、结论先行

一家外部 AI 软件 = **两个独立插件**，各自装、各自开关，共享一个显式 `software_id`：

| 插件 | kind | 装了什么之后 | 用户看到的 |
|---|---|---|---|
| `plugins/model-providers/cursor/` | `model-provider` | Plobi 主循环能用 Cursor 里的模型 | 模型/订阅额度界面出现 Cursor 卡片 |
| `plugins/guests/cursor/` | `guest-surface` | 首席能控制 Cursor 里的会话 | 客席设置界面出现 Cursor |

两者互不依赖：只装额度插件 ⇒ 能用 Cursor 的模型但不能派活；只装客席插件 ⇒ 能派活但主循环没有 Cursor 的模型。
两个都装 ⇒ 卡片、模型 picker、客席列表里是**同一条软件身份**，不会互相不认识。

「不管 CLI、ACP 还是 GUI 点击都是一个插件声明」——这句落成一条规则，已照此实现：
**接入方式的差异只允许出现在客席清单的 `route:` / `hid_adapter:` 与 `guest:` 的事实里，
不允许出现在插件目录数量上。** 一个软件一个客席入口，腿有三条还是一腿都没有，是这个入口的属性。

开关是**按插件**的：`plugins.disabled` 里写 `cursor`（或 `cursor-guest`、`cursor-provider`）
任一别名，两侧同时从运行态消失。用户不需要理解「两个插件」才知道怎么关掉一家。

---

## 二、地基已有的四件事（没有重造）

### 2.1 `kind` 分发机制已在，只补了一种

`plobi_cli/plugins.py`：

```python
VALID_PLUGIN_KINDS: Set[str] = {
    "standalone", "backend", "exclusive", "platform", "model-provider", "guest-surface",
}
```

`PluginManifest.kind` 默认 `standalone`，语义是「这个插件属于哪一类、由谁负责装载」。
`guest-surface` 与 `model-provider` 在装载流程里走同一种待遇：**只登记清单，不 import 代码**。

```python
if manifest.kind in {"model-provider", "guest-surface"}:
    # 声明类插件：谁用谁去装。额度侧看 providers/__init__.py，
    # 客席侧看 agent/guest_plugins.py。这里再 import 一遍就重复注册了。
    continue
```

### 2.2 额度插件的形状已经定型

`plugins/model-providers/<name>/` 就是两件东西：

```
plugins/model-providers/cursor/
├── plugin.yaml     # 身份牌：name / display_name / kind / software_id / version / description / author
└── __init__.py     # ProviderProfile 子类 + register_provider(profile)
```

`plugin.yaml` 里没有额度声明，它只是身份牌与开关位；真正的 profile 在 `__init__.py`。
`plugins/model-providers/` 下 46 个插件全部是这个形状。

### 2.3 「借本机软件用它的模型」有两种腿，别混

| 腿 | 样板 | 什么时候用 | Cursor 用了吗 |
|---|---|---|---|
| ACP / external_process | `qwen-acp`、`cline-acp`、`opencode-acp`、`gemini-acp`、`copilot-acp` | 本机 CLI 自己会 `session/new` 报模型 | **没用** |
| 本机额度网关（bezel） | `HubSoftwareProfile` 那一批 | 模型要经 gateway 转出去，凭据在网关手里 | **用了** |

Cursor 走的是第二条：这台机器上 Cursor 只有编辑器，`agent` 命令不存在（清单里
`install.note` 已如实记下这件事）。所以额度侧不假装自己有 ACP，而是继承组 owner 的端点与凭据：

```python
class CursorProfile(HubSoftwareProfile):
    """Cursor 的额度身份：端点/凭据/请求字段仍归组，这里只认名字与屏上标签。"""

cursor = CursorProfile(name="cursor", group=GROUP_ID, api_mode="chat_completions",
                       base_url=bezel_base_url(), auth_type="api_key", ...)
register_provider(cursor)
```

两条腿共同的红线：**禁止 `fallback_models` 种子表。** 模型名只能来自真实名册
（ACP 的 `session/new` 回答，或网关的模型表），没登录就返回空，让 provider 在 configured gate 上失败，
而不是显示成一排点了会报错的模型。`qwen-acp` 的类注释写死了这条判据，Cursor 照抄。

### 2.4 两侧界面与 RPC 出口都在，一行没改

| 侧 | 前端 | 后端 | 12-12 之前的数据来源 |
|---|---|---|---|
| 额度卡片 | 模型/订阅额度界面 | `providers/` registry | `bezel/.../providers.yaml` 生成表 |
| 客席列表 | `app/settings/offload-settings.tsx` | `plobi/console/router.py` 的 `getOffloadAgents` | `agent/vendor_registry.py` 的 `VENDOR_ROWS` |

客席界面调的 `getOffloadAgents(refresh)` / `setOffloadAgentEnabled(name, bool)` /
`startOffloadLogin(name)` / `setOffloadAgentAccount(name, account)` 四个口**签名一个没动**。
插件化改的是这四个口背后读谁，不是界面。

---

## 三、Cursor 的两张清单：实际长什么样

### 3.1 额度插件 `plugins/model-providers/cursor/`

```yaml
name: cursor-provider
display_name: pluginNames.model-providers-cursor
kind: model-provider
software_id: cursor          # 认领键：见 §4
version: 1.0.0
description: 使用本机 Cursor 里的模型。
author: NousResearch
```

`__init__.py` 见 §2.3。关键在于它**不自己持有** `card` / `login: oauth` 这些语义 ——
那些仍在 `providers.yaml` 的执行层里；插件持有的是「Cursor 这条 provider 身份叫什么、标签是什么」。

### 3.2 客席插件 `plugins/guests/cursor/`

```yaml
name: cursor-guest
display_name: pluginNames.guests-cursor
kind: guest-surface
software_id: cursor          # 与额度插件互认的唯一键
order: 3                     # 客席屏名册顺序（＝搬进插件之前那一行的位置），不要随手重排

route:                       # 三条接入方式，一个声明
  surface: cursor
  path: hid                  # 首选腿
  reason: Cursor 有 HID 适配器，直接点它的界面
  fallback: bezel            # 回退腿

hid_surface: cursor
hid_adapter: cursor:CursorAdapter      # 只点名，实现仍在 hid/adapters/cursor.py

guest:                       # 这一家的 VendorRow 事实，字段名与 dataclass 逐字一致
  id: cursor
  binary_name: cursor
  offloadable: false         # 设计状态：有会话、没接成派活目标
  install:
    command: irm 'https://cursor.com/install?win32=true' | iex
    binary: agent
    verified: true
    note: 台机器上只有编辑器，那个命令不叫 agent；这一家还没接派活腿
  session: {vendor: cursor, shape: sqlite-kv-json, db_rule: {...}, ...}
```

`software_id` 与 `name` 不同：`name` 是插件名（`cursor-guest`），`software_id` 是软件身份（`cursor`）。
**这就是两插件互认的全部机制，没有关联表。**

---

## 四、两个插件怎么互认（代码里的两条线）

```
                        software_id: cursor
                        ┌──────────────┴──────────────┐
        kind: model-provider                  kind: guest-surface
        plugins/model-providers/cursor        plugins/guests/cursor
                        │                             │
      providers/__init__.py                agent/guest_plugins.py
      plugin_software_ids() 认领            load_guest_plugins() 读出 guest: 段
                        │                             │
      register_software_providers()           VENDOR_ROWS（按 order 排序）
      跳过已被认领的 sid                     → EXTERNAL_AGENTS / LOGIN_HINTS
                        │                    → RESUME_ARGV / OFFLOAD_CONTRACT
      额度卡片 + 模型 picker                 → ROUTE_TABLE / HID_ADAPTERS
                        │                             │
              主循环用 Cursor 的模型          首席控制 Cursor 的会话
```

两条实现细节值得记：

1. **额度侧的「认领」**：`providers/__init__.py` 的 `plugin_software_ids()` 扫所有
   `plugins/model-providers/*/plugin.yaml` 的 `software_id`；`providers/hub_software.py`
   的 `register_software_providers()` 遇到 `sid in claimed` 就跳过生成表里那条默认模板。
   于是 `HUB_SOFTWARE` 仍保留为「哪些家在网关后面」的全集，但**「Cursor 的 provider 是谁」
   只有一处真源**。
2. **两插件不互相 import**，唯一共享的是 `software_id` 字符串。额度插件不该为了知道
   「这家能不能派活」去 import 客席插件，反之亦然。要问跨侧信息，问 registry。

---

## 五、落地台账（原缺口 → 现状）

| # | 原缺口 | 今天的处置 | 状态 |
|---|---|---|---|
| 1 | `guest-surface` 不在 `VALID_PLUGIN_KINDS` | 枚举补一种；`plugins.py` 装载流程加「只登记不 import」分支；插件设置页新增 `guests` 分组（四语 i18n） | **完成** |
| 2 | `getOffloadAgents` 读 `VENDOR_ROWS` 硬编码 | 未改读谁，而是把 `VENDOR_ROWS` 本身改成从插件长出（50 家）。四个 RPC 口零改动，屏上行数逐项不变 | **完成**（换了更省的做法） |
| 3 | Cursor 额度身份只在 `providers.yaml` | 新建 `plugins/model-providers/cursor/` 认领，`hub_software` 尊重认领。provider 总数 74 不变 | **完成** |
| 4 | Cursor 客席事实散在 4 处 | 归并成 `plugins/guests/cursor/plugin.yaml`；`compute_router` 与 `hid/adapters` 改为 `BASE_* + 插件派生` | **完成** |

缺口 1 的连带影响提前认了：`VALID_PLUGIN_KINDS` 被 `plugins.py` 校验、`plobi plugins list`、
`plugins-settings.tsx` 分组共读。分组落点先定（`guests` 排在 `providers` 与 `experimental` 之间），
再动枚举。

**为什么缺口 2 选了「改 VENDOR_ROWS 的来源」而不是「改第二个读表的人」**：`VENDOR_ROWS`
有四张派生出口表（`EXTERNAL_AGENTS` / `LOGIN_HINTS` / `RESUME_ARGV` / `OFFLOAD_CONTRACT`），
改变它的来源一次收口四处；若改成 `getOffloadAgents` 去并集，另外三处仍然是硬编码，漂移照旧。

---

## 六、阶段台账

| 阶段 | 动作 | 判据 | 结果 |
|---|---|---|---|
| D0 | 加 kind、i18n 占位、插件页分组 | 全量插件测试不变红 | 通过（`tests/plobi_cli/test_plugins*.py` 235 passed，唯一红是无关的 curses 环境） |
| D1 | 立 `plugins/guests/cursor/plugin.yaml`，只声明不接线 | yaml 能被解析 | 通过 |
| D2 | `VENDOR_ROWS` 改成由插件长出，50 家全搬 | 逐字段与搬迁前相等 | 通过：`rows=50 roster=48`，`row_order` 一致，逐 id 行内容无差异 |
| D3 | `compute_router.RULES` / `hid/_ADAPTERS` 改读插件 | surface 行为逐项等价 | 通过：`browser/cursor/marvis` 三条，`path`/`fallback` 不变 |
| D4 | Cursor 额度身份搬进插件 | 额度卡片文案 / 字段等价 | 通过：provider 数 74，`/v1/models` 字段一致 |
| D5 | 收编 bezel protocol leg，bezel 退为纯执行层 | bezel 不再持有「Cursor 是谁」 | **未做**（依赖 provider-layer 阶段 4/5） |

每一阶段的判据都是**等价**，不是「功能跑起来了」。D2 尤其 —— 50 家里先只搬 Cursor 一家对账，
确认零 diff 之后才全量搬；全量搬完再对账一次。

---

## 七、最容易踩的五条

1. **不要写 `fallback_models`。** 种子表是「用户选中一个已经不存在的模型」的固定成因。
2. **`software_id` 不许派生自路径或插件名。** `cursor-guest` 派不出 `cursor`，
   `plugins/guests/cursor` 派得出但一旦允许用户插件覆盖就断。必须是显式字段。
3. **两个插件可以版本不同步。** 用户可能只升级一个。任何一侧都不许假设另一侧存在或同版本。
4. **`offloadable: false` 是设计状态，不是缺省。** 搬清单时这条不许因为「反正都 true」就省掉。
5. **不要为了「一家一个插件」把腿拆成多个插件。** 三条腿是一个入口的属性，拆开就会出现
   「Cursor 装了三个」这种界面。

---

## 八、与其他文档的关系

- `docs/provider-layer.md` —— 只管额度聚合这一半，本文 §3.1 是它的 Cursor 实例。
- `docs/guest-layer.md` —— 只管客席这一半，本文 §3.2 是它的落地形状；那文第四节已同步为
  `plugins/guests/<id>/plugin.yaml`（目录名就是 `guests`，不是占位的 `guest-surfaces`）。
- `docs/plugin-platform.md` —— kind 与插件设置页分组的既有规范，`guests` 分组服从它的页签结构。
*（内容由AI生成，仅供参考）*
