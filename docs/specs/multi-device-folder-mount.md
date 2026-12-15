<!-- 本文件由 Docs/ 脱敏迁移而来，公开版。 -->
---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: 8eedff1fe7e84c1d5b90a145153aac3c_2733e3b3e98011f1aa8b525400dc9a98
    ReservedCode1: gPWXMz1mvbvPqKCxNxLHxOXxL91AneOs6QbW4PV9dsruS3ZlZgQh6mvXKqXkFDOo0uhFMMqYx3OrvbQDfZ0pQfoFbtyKCbg4S60zzKR88X6GGA1PlDJhwUWQq6tCKVSA/V8PxLieXXfV+U16b9gKLHF1biLsiSfZlVvUg5mHJs80gk8IpWP699bmI7s=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: 8eedff1fe7e84c1d5b90a145153aac3c_2733e3b3e98011f1aa8b525400dc9a98
    ReservedCode2: gPWXMz1mvbvPqKCxNxLHxOXxL91AneOs6QbW4PV9dsruS3ZlZgQh6mvXKqXkFDOo0uhFMMqYx3OrvbQDfZ0pQfoFbtyKCbg4S60zzKR88X6GGA1PlDJhwUWQq6tCKVSA/V8PxLieXXfV+U16b9gKLHF1biLsiSfZlVvUg5mHJs80gk8IpWP699bmI7s=
---

# 多端工作目录挂载（Multi-Device Folder Mount）

> 状态：内核已实现（`tools/mounted_folders.py` 路由表、`tools/environments/mounted.py` 零镜像环境、`ProjectFolder.device_id` / `uid`、`projects.add_folder` 带 `device_id` 的入参校验）；未实现：添加设备的入口（注册表只有 `Registry.add()`，没有 `mounts.add` RPC 与表单）、配对之后的传输层（`devices.sync` 只折账本，entries 由调用方搬）
> 定位：specs / 形态契约候选
> 关联：`Docs/SPEC-FINAL.md`、`Docs/specs/architecture.md`、`Docs/specs/console-ui.md`
> 结论摘要：**不是文件同步问题，是工作目录抽象层的设备维度扩展问题；底座 80% 已具备，缺的是设备侧守护进程与分派层。**

---

## 1. 需求定义

### 1.1 用户原话

> 挂载文件夹是指用户自己在这个界面可以给这个 Agent 选择其他设备的工作目录。

界面证据（`Edit agent` 对话框，`apps/desktop/src/i18n/en.ts`）：

- `Working folders` 区域：已有一个条目，显示绝对路径 + `primary` 标签 + 移除按钮
- `+ Add a folder` 入口
- 同一对话框还有 `Name in the rail`、`English name`、`Icon and colour`、`Rail preview`

### 1.2 语义澄清

| 项 | 结论 |
|---|---|
| 是同步吗 | **不是**。没有本地副本、没有镜像、没有冲突合并 |
| 是挂载吗 | **语义上是**：Agent 的文件工具把远程目录当作自己的 cwd 直接读写 |
| 源在哪 | 远程设备磁盘，就地读写，不落地到本机 |
| 离线行为 | 直接报错（连不上就是连不上），**不回退、不缓存** |
| 一个 Agent 能挂几个 | 多个，且可跨设备混合 |
| 读写方向 | 双向（远程可读可写，非只读镜像） |
| 面向谁 | 产品能力，面向所有用户，不是个人自用脚本 |

### 1.3 与既有"远程执行环境"的区别（关键）

仓库现有的远程后端（SSH/Modal/Daytona）是 **local-as-source** 模型：本地是文件真源，
`FileSyncManager` 把本地文件 upload 到远端去执行，再 `sync_back` 回来。

本需求是**反方向**：远端是文件真源，本地从不持有副本。

> 这一条决定了 `tools/environments/file_sync.py`（465 行，`FileSyncManager.sync / sync_back /
> _sync_back_impl`）**不能直接复用**，只能作为"远端无持久盘"场景的旁证。多端挂载必须走
> "无 sync 的直连 environment"。

---

## 2. 代码现状实证

### 2.1 已有的解耦（最大利好）

```
tools/file_tools.py:1189     file_ops = ShellFileOperations(terminal_env)
tools/file_operations.py:433 class FileOperations(ABC)      # 抽象层，只定义语义方法
tools/file_operations.py:792 class ShellFileOperations(FileOperations)
tools/file_operations.py:835     def _exec(self, command, cwd=None, timeout=None, ...)
```

`ShellFileOperations` 的 `read_file`(1072) / `read_file_raw`(1221) / `write_file`(1339) /
`delete_path`(1270) / `move_file`(1321) / `search` 全部经 `_exec()` 下发 shell 命令，
**不直接调用 Python `open()`**（例外：`_python_delete`(1278) 用 `python -c`，仍走远端解释器）。

**结论**：文件操作层与执行环境已经解耦。把 `terminal_env` 换成远程环境，整套文件工具
自动变成远程操作，不需要重写 file_operations。

### 2.2 已有环境后端

`tools/environments/`：`base.py` `local.py` `docker.py` `ssh.py` `modal.py` `daytona.py`
`singularity.py` `file_sync.py`

`BaseEnvironment`（base.py）只有命令执行抽象：
`__init__(cwd, timeout, env)` / `execute(...)`(893) / `_run_bash` / `_wrap_command` /
`_update_cwd` / `_extract_cwd_from_output` / `cleanup()`(abstract)。
**没有 read_file / write_file 抽象方法** —— 这正是 `ShellFileOperations` 存在的原因。

`SSHEnvironment`（ssh.py）已实现：
- `__init__(host, user, cwd="~", timeout=60, port=22, key_path="")`
- spawn-per-call（每次 `exec` 起一个新 `ssh ... bash -c`）
- ControlMaster 连接复用，控制目录 `tempfile.gettempdir()/"plobi-ssh"`（注意 macOS
  `sun_path` 104 字节限制，已做哈希处理）
- cwd 通过带内标记持久化，会话快照保留环境变量

**结论**：远程执行环境现成；Windows 路径转换可借鉴 `local.py` 的
`_msys_to_windows_path`(23) / `_windows_to_msys_path`(51) / `_resolve_safe_cwd`(69)。

### 2.3 数据结构现状

`apps/desktop/src/types/plobi.ts`：

```ts
export interface ProjectFolder {
  path: string
  label: null | string
  is_primary: boolean
  added_at: number
}
export interface ProjectInfo {
  ...
  primary_path: null | string
  folders: ProjectFolder[]
}
```

`ProjectFolder` **没有设备维度**，`path` 隐含"本机绝对路径"。
`ProjectInfo.folders` 数组形状已经是"一个 Agent 多个目录"，扩成跨设备是**增量改动**，
不是推翻重来。

### 2.4 设备配对：不存在

`plobi_cli/subcommands/pairing.py` 的 `pairing list / approve / revoke / clear-pending`
是 **DM 用户授权**（platform 取值为 telegram / discord / slack / whatsapp），
与设备间信任无关。

`grep device_id / peer_id / pair_device` 在 `tools/` `plobi_cli/` `agent/` 无有效命中。

**结论**：设备发现、配对、长期凭据全部需要新建。

---

## 3. 方案对比

### 3.1 传输与目录暴露方式

| 方案 | 机制 | 用户成本 | 权限边界 | 判定 |
|---|---|---|---|---|
| 系统 OpenSSH Server | 远程起 sshd，本机 SFTP | Win 需管理员装可选功能并开服务；macOS 需开"远程登录" | 系统账号级，**暴露整机**，过宽 | 备选（**不推荐作默认**） |
| **Plobi 自带守护进程** | 两端都装 Plobi，远端 daemon 监听，配对密钥认证 | 零额外配置，装好就有 | daemon 只暴露配置里的白名单根 | **推荐** |
| SMB 共享 | Win 原生共享，macOS `mount_smbfs` | 需建共享、管账号；macOS 挂载要凭据进 Keychain | 共享级 | 不推荐（跨平台语义与凭据管理都别扭） |
| macFUSE + SSHFS | 内核层挂载成 /Volumes | 需装 macFUSE 并授权内核扩展 | 系统级 | 不推荐（产品化灾难：安装授权 + 崩溃风险） |
| 同步镜像（Syncthing / rclone bisync） | 双向同步出本地副本 | 中 | 目录级 | **排除**（违反"不落地"语义，且需处理冲突） |

### 3.2 若自建 daemon，协议选型

| 选项 | 优点 | 代价 |
|---|---|---|
| `ssh2` 的 **server 模式**（纯 JS，client/server 双端） | 复用成熟 SSH/SFTP 协议栈，不自己写加密；Node 生态可直接嵌进 Electron 主进程或独立 node 进程 | server 模式生产案例少，需压测与安全审计；SSH 协议面比必要的大 |
| 自建 HTTP/2 + JSON-RPC + TLS | 面小、易审计、易加流控 | 加密/认证要自己组装（建议 `@noble/*` 现成原语，禁止手搓） |
| Noise（NKpsk0）+ 自定义文件 RPC | 前向保密 + 无证书，配对体验最好 | 协议自造，调试成本高 |

建议：**M1 用 `ssh2` server 模式跑 SFTP 子系统**（最小代码量、协议成熟），
同时把 daemon 的对外接口收窄到「只实现 SFTP 的 open/read/write/stat/readdir/rename/remove」
七类操作 + 白名单根校验。后续若要脱离 SSH，再换自建传输，上层不动。

### 3.3 内嵌 VFS 抽象（评估后否决）

- Node 自 **v26.4.0** 起有 `node:vfs`，但标记 `Stability: 1 - Experimental`，
  且**必须** `--experimental-vfs` 启动；官方文档明写 "The VFS API is not a sandbox,
  permission system, or access-control mechanism"。
- 依赖实验性 flag 上产品线不可接受。
- 但它的**模式**是对的（mount point → provider 路由），可作为内部设计参照，不必引入。

---

## 4. 推荐架构

```
┌──────────────────────────────────────────────────────────┐
│ UI: Edit agent → Working folders                         │
│   [+ Add a folder] → 本机目录 / 其他设备目录              │
│   每行显示: 设备徽标 + 路径 + primary 标记 + 连通状态       │
└───────────────────────┬──────────────────────────────────┘
                        │ ProjectFolder { device_id, path, ... }
┌───────────────────────▼──────────────────────────────────┐
│ Folder Registry（新增，本机）                              │
│   folder → DeviceEnvironment 实例（惰性建连、空闲回收）     │
└───────────────────────┬──────────────────────────────────┘
        ┌───────────────┴────────────────┐
        │                                │
┌───────▼────────┐              ┌────────▼─────────┐
│ LocalEnvironment│              │ RemoteEnvironment│
│ (已有 local.py) │              │ (ssh.py 扩展)    │
└───────┬────────┘              └────────┬─────────┘
        │        BaseEnvironment.execute  │
┌───────▼────────────────────────────────▼─────────┐
│ ShellFileOperations(terminal_env)  ← 按 folder 分派 │
│ read/write/patch/delete/move/search               │
└───────────────────────────────────────────────────┘
                        │
┌───────────────────────▼──────────────────────────┐
│ 远端 Plobi daemon（Win/mac 对等）                  │
│  SFTP 子系统 + 白名单根 + 路径规范化 + 审计日志      │
└──────────────────────────────────────────────────┘
```

### 4.1 路径命名空间

内部统一表示：`<device_id>://<绝对路径>`

- 本机：`local://<local-root>/Courses/...`
- Windows：`dev_win01://<win-path>`

规则：
1. 文件工具入参含 `device_id://` 前缀 → 直接用该设备环境。
2. 入参为裸路径 → 解析归属：命中某个 folder 的根前缀则用该 folder 的设备，否则回落 primary。
3. 返回值向用户展示时，剥掉 `device_id://`（单设备场景）或显示为「设备名: 路径」。
4. Windows 盘符路径在 SSH 命令里需转 MSYS 形式（`/d/Courses/...`），转换函数参照
   `local.py:23 _msys_to_windows_path` 反向实现。

### 4.2 分派层改造点

| 位置 | 现状 | 改造 |
|---|---|---|
| `tools/file_tools.py:1189` | 单例 `ShellFileOperations(terminal_env)` | 改为 `get_file_ops(path)`，按路径解析设备后取对应实例 |
| `ProjectFolder` | `{path,label,is_primary,added_at}` | 加 `device_id: string`（本机为 `"local"`）、`remote_root` |
| `ProjectInfo.primary_path` | 单值 | 保持，但语义收紧为"Agent 启动 cwd 锚点" |
| `ShellFileOperations` | 自带 `cwd` | 增加 root 约束：解析后的真实路径必须落在该 folder 的 `remote_root` 内 |

### 4.3 断线与会话语义

- 建连超时（默认 5s，可配）→ 返回结构化错误 `DEVICE_OFFLINE`，附设备名与最后可达时间。
- **禁止**静默回落本地同名路径（会造成"写错机器"的灾难）。
- **禁止**本地缓存待同步（违反需求）。
- 长任务（批量读）遇断线 → 整体失败并报告已完成部分，不做续传（M1）。
- ControlMaster 复用（ssh.py 已有）用于避免每次 spawn 握手开销。

### 4.4 安全

1. daemon 只暴露 **白名单根**：配置里显式列出的目录，其余路径一律 `EACCES`。
2. 路径规范化：拼接后 `realpath`，必须仍在根内；拒绝 `..` 逃逸、拒绝符号链接指向根外。
3. 凭据：配对时生成本机密钥对，公钥存对端；后续连接用 pinned host key + 设备 token。
   首次配对用**一次性短码**（6 位，60s TTL，单次有效），防止未授权加入。
4. 审计：daemon 侧记录每次读写的设备、路径、时间、结果，供用户事后核查。
5. 风险提示：本能力等于把远端磁盘的读写权交给 Agent，UI 必须在添加远程目录时明确提示
   「该目录下的文件可被本 Agent 读写与删除」。

---

## 5. 待裁定问题

| # | 问题 | 倾向 |
|---|---|---|
| Q1 | `primary` 允许是远程目录吗 | 允许，但添加时校验可达；不可达时 Agent 启动降级为警告，不静默切换 |
| Q2 | 同一路径可被多个 Agent 挂载吗 | 可以，各 Agent 独立 folder 列表；不引入全局锁 |
| Q3 | 多设备同名相对路径如何消歧 | 文件工具返回值必须带设备标识，禁止歧义回填 |
| Q4 | 设备间复制文件（Mac → Win）走什么 | M1 走本机中转（读→写两条流，SFTP 不落地磁盘）；M2 考虑 daemon 间直传 |
| Q5 | Windows daemon 是常驻系统服务还是随客户端启动 | 随客户端启动（用户级，免管理员权限）；常驻服务作后续可选 |
| Q6 | 是否支持挂载移动端（iOS/Android）目录 | 暂不设计，接口留 device_kind 字段 |
| Q7 | 一个 Agent 的 folder 数上限 | 建议 16，防止 UI 与连接池膨胀 |

---

## 6. 分阶段

### M1（最小可用闭环）

1. 配对流程：手动输入对端 IP + 一次性短码，双向交换公钥，落库为 `Device`
2. Win/mac 对等 daemon：`ssh2` server 模式 + SFTP 子系统 + 白名单根
3. `ProjectFolder` 加 `device_id`，UI `+ Add a folder` 增加「本机 / 其他设备」分支
4. `get_file_ops(path)` 分派层，替换 `file_tools.py:1189` 单例
5. 验证标准：在 Mac 的 Agent 里，对 Windows 上的一个目录完整跑通
   **列目录 → 读文件 → 写文件 → 改文件 → 删除**，Windows 侧 `git status` 可见对应变更
6. 断线验证：关闭 Windows 侧，同一操作返回 `DEVICE_OFFLINE`，无本地残留文件

### M2

- 局域网 mDNS 自动发现（`bonjour-service`，参考 Cherry Studio 的
  `LocalTransferService`：`find({type, protocol:'tcp'})` + up/down 事件 + 广播到 renderer）
- 连接池与空闲回收、并发读写限流
- 大文件流式（SFTP 分段，避免整文件进内存）
- 设备管理 UI（设备列表、在线状态、吊销）

### M3

- 跨网段连接（用户明确不用 Tailscale，需自建中继或公网端口映射，另立文档）
- daemon 间直传、目录级 ACL、只读挂载选项

---

## 7. 明确不做

- 不做文件同步镜像（Syncthing / rclone bisync / Unison 一律不用）
- 不做按需下载式占位文件（placeholder）——Syncthing 官方已明确回绝该特性
  （平台特定、Linux 需 FUSE 要 root），本产品不引入
- 不引入 `node:vfs`（实验性 + 非安全边界）
- 不与 OneDrive 等按需下载云盘共用同一物理目录（同一目录只能由一个引擎当家）
- 不做"另一个设备的 Agent 信息与本机聊天记录双向合并"——这是**另一件事**（离线可改、
  重连追平、append-only 求并集 + 向量时钟），与本能力无共享模块，另立 spec
*（内容由AI生成，仅供参考）*
