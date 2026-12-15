<!-- 本文件由 Docs/ 脱敏迁移而来，公开版。 -->
# 多端协作：设备配对、Agent 对称与聊天续接

> 状态：S0 设计冻结稿（2026-11-30）
> 前置文档：[`session-history-sync.md`](session-history-sync.md)（会话消息流真源的增量同步，本文引用不重复）
> 同级文档：[`multi-device-folder-mount.md`](multi-device-folder-mount.md)（挂载＝访问，状态见该文）

---

## 一、这个功能对用户是什么（先看这节）

用户在设置里做**一次**配对，之后：

| 用户看到的现象 | 背后机制 |
|---|---|
| 「添加设备」，选一台已连过的机器，一键配对 | 复用挂载已有 SSH 通道，握手换身份，双端记信任 |
| 打开「同步 Agent」，两台机器上的首席列表一样：名字、品类、绑的文件夹、显示名都一致 | 配置镜像（声明式复制，后写覆盖先写） |
| 在 A 上给某个文件夹改名 / 新绑一个文件夹，B 上跟着变 | 同上，挂载目录属于配置镜像范围 |
| 打开「同步聊天记录」，在 A 聊完切到 B 能接着聊 | 会话消息流增量同步（见 `session-history-sync.md`） |
| 只开「同步记忆与摘要」，B 上不知道逐字记录，但知道"这阵子在忙什么" | 轻量档：记忆条目 + 工作摘要 |

**一句话**：访问（磁盘）不做同步；**配置做镜像，状态做合并，在线态做实时**。三件事三种机制，三个独立开关。

---

## 二、三层切分（架构地基）

| 层 | 对象 | 语义 | 离线 | 冲突 | 机制 |
|---|---|---|---|---|---|
| 访问层 | 工作目录、文件 | 就地读写，不落地副本 | 直接报错 | 不存在 | SSH/SFTP（已落地） |
| 配置层 | Agent 定义、项目、文件夹绑定、挂载端点 | **镜像**：以一端为准整条覆盖 | 各自可改，重连后收敛 | LWW（修订号优先） | `config_mirror` + 墓碑 |
| 状态层 | 会话消息流 | **合并**：两头都可能写 | 各自写，后追平 | 租约消灭并发；剩余分叉不自动合 | oplog + watermark（见既有 spec） |
| 状态层（轻） | 记忆条目、工作摘要 | 合并（弱覆盖） | 同上 | 按 `updated_at` LWW | 简化版，不占租约 |
| 实时层 | 在线状态、运行中任务、待确认授权 | **过时即失效** | 不适用 | 不做合并 | 心跳 + 事件流 |

**红线**：实时层绝不允许进 oplog。否则会出现"三天前还有一个任务在跑"的幽灵状态。

---

## 三、真源映射（改哪里、动什么文件）

| 数据 | 真源位置 | 现有形态 | 同步承担 |
|---|---|---|---|
| 首席名册 | `<shared_root>/plobi/projects.yaml`（可被 `PLOBI_PROJECTS_CONFIG` 覆盖） | YAML 行 | 配置镜像 |
| 首席档案 | 每个首席目录下 `dossier.json` | JSON | 配置镜像（只镜像 user-editable 字段） |
| 项目 / 项目文件夹 | `projects.db`：`projects`、`project_folders` | SQLite | 配置镜像 |
| 挂载设备端点 | `PLOBI_HOME/mounted_folders.json` | JSON | 配置镜像 |
| 会话 / 消息 | `state.db`（`plobi_state`）：`sessions`、`messages`、`session_model_usage` | SQLite | 会话同步 |
| 记忆 | `memory_store.db` | SQLite | 轻量档 |
| 设备信任 | `PLOBI_HOME/device_peers.json` | **新增** | 配对产物，不同步 |

不参与同步：`messages_fts`（重建）、`response_store.db`（可淘汰缓存）、`tools/environments/file_sync.py`（不复用）。

---

## 四、设备配对

### 4.1 为什么不另造传输层
挂载已经建立了「设备 → SSH 端点（host/user/key_path/port）」的映射。再做一个配对通道等于养两套连通性代码。**配对 = 给已有端点加一层信任与范围语义**。

- `device_id` 沿用挂载 id（如 `win01`），但语义升级：从"文件夹端点"→"设备身份"。
- 同一 `device_id` 在 `mounted_folders.json` 与 `device_peers.json` 中必须一致，缺一端时以 `mounted_folders.json` 为准补齐。

### 4.2 交互流程（用户视角）
1. 设置 → 设备 → **添加设备**
2. 下拉选择已有端点（不要求手输 `win01://<win-path>`，也不要求手敲主机名）
3. 点「配对」→ 后台握手 → 双端出现对方卡片
4. 卡片上勾选同步范围：`Agent 配置` / `聊天记录` / `记忆与摘要`

### 4.3 握手内容
双端交换并各自落盘：

```json
{
  "device_id": "win01",
  "name": "Turtlelet",
  "platform": "win32",
  "app_version": "0.3.5",
  "schema": 1,
  "host": "100.x.x.x",
  "user": "xgbc",
  "port": 22,
  "paired_at": 1764400000,
  "token_fingerprint": "sha256:…",
  "scopes": {"agent_config": true, "chat_history": false, "memory_summary": true}
}
```

- `token` 只存指纹（`sha256:` 前缀），明文不入盘——沿用 `state.db` 的 `_SECRET_FILE_NAMES` 纪律。
- 配对是双向的：A 记 B，B 记 A；一端删除即视为解除（对端下次连接时收到 `unpaired` 拒绝）。

### 4.4 未连接设备要显式可见
镜像回来的挂载条目，如果本机没和该端点配对，**列表里必须显示为"未连接设备"，不允许静默消失**。

---

## 五、配置镜像（Agent 对称 + 挂载目录跟随）

### 5.1 条目标识
现有数据没有全局主键，必须先补：

| 实体 | 自然键 | 派生 uid |
|---|---|---|
| agent | `agent_id_for(name, role)` | `agent:<agent_id>` |
| project | `slug` | `project:<slug>` |
| project_folder | `(project_id, path)` | `folder:<sha1(project_id|path)[:16]>` |
| device_endpoint | `device_id` | `device:<device_id>` |

uid 由自然键**确定性派生**，不随机生成——这样两端对同一实体算出同一个 uid，天然对齐。

### 5.2 每条目携带的元数据（additive migration）
```sql
ALTER TABLE projects         ADD COLUMN uid TEXT NOT NULL DEFAULT '';
ALTER TABLE projects         ADD COLUMN rev INTEGER NOT NULL DEFAULT 0;
ALTER TABLE projects         ADD COLUMN updated_at REAL NOT NULL DEFAULT 0;
ALTER TABLE projects         ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0;
ALTER TABLE project_folders  ADD COLUMN uid TEXT NOT NULL DEFAULT '';
-- … 同上四列
```
`projects.yaml` / `dossier.json` / `mounted_folders.json` 的对应条目同理加 `uid / rev / updated_at / deleted` 键。

### 5.3 收敛规则
比较键 `(rev, updated_at, origin_device)` 字典序，大者胜：

1. **墓碑优先**：`deleted=1` 且时间不早于对端 ⇒ 删除生效，并保留墓碑（防重装后尸体还魂）
2. **rev 高者胜**：同 uid 直接覆盖，不做字段级合并
3. **同 rev 同时间**：按 `origin_device` 字典序决胜（确定性，避免两端来回抖）
4. **删除后重建**：新条目必须拿到比墓碑更高的 `rev`，否则不复活

### 5.4 挂载目录镜像的语义（必须说清）
A 添加「挂载 B 的 `<win-path>`」→ 同步到 C 后，C 上这条指向的仍是 **B 的 `<win-path>`**，**不是** C 自己的同名目录。

- `device_id` 字段原样镜像，不改写
- C 未与 B 配对 ⇒ 显示「未连接设备 · Turtlelet · <win-path>，可点"去配对"
- 改名（`label`）属于配置，跟着镜像走，**不做本地别名**——否则两端永远对不上

---

## 六、开关矩阵

设置页一个设备一行，三个勾：

| 开关 | 同步内容 | 冲突策略 | 阶段 |
|---|---|---|---|
| Agent 配置 | 名册行、dossier 可编辑字段、项目、文件夹绑定、挂载端点 | LWW + 墓碑 | S0 |
| 记忆与摘要 | `memory_store.db` 条目 + 会话工作摘要 | `updated_at` LWW | S1 |
| 聊天记录 | `sessions` / `messages` / 用量表 | 租约 + oplog + 分叉 | S2 |

开关粒度：**per-device**。不做 per-agent 开关（用户认知负担大，收益低）；将来若需要，加在 agent 行上作减项。

---

## 七、分阶段与验收标准

### S0 · 配对与配置镜像（本轮开工）
- `device_peers.json` + 配对握手（后端）
- `config_mirror`：快照导出、合并、应用（纯函数 + 落盘）
- 单端 dry-run 验证：导出快照 → 篡改 → 应用 → 数据一致

验收：
1. 双设备配对后，`device_peers.json` 两端互相可见
2. A 新增一个 agent，B 拉取后名册出现同名同品类同路径条目
3. A 给文件夹改名，B 的 label 跟着变
4. A 删除一个 agent，B 收到墓碑后删除，且重启后不复活
5. C 端收到指向 B 的挂载条目，显示"未连接设备"而非消失

### S1 · 记忆与摘要
- `memory_store.db` 增量导出（按 `updated_at` 水位）
- 工作摘要：会话级摘要行 + 最近 N 轮

验收：A 聊完 → B 打开该 Agent 能看到摘要与新增记忆，不出现逐字消息。

### S2 · 聊天记录接续
直接引用 `session-history-sync.md` 的 S1/S2/S3，不在此重复。

---

## 八、接口冻结点（**待批准后才落地**）

按既有纪律，下列改动先申请后动：

| # | 冻结点 | 改动 | 风险 |
|---|---|---|---|
| 1 | `projects.db` | 三表各加 `uid/rev/updated_at/deleted` 列（additive） | 中：所有写路径需维护 rev |
| 2 | `project_folders` 主键 | 保持 `(project_id, path)` 不变，uid 只作辅助索引 | 低 |
| 3 | `mounted_folders.json` | 条目加 `uid/rev/updated_at/deleted` | 中：旧文件需 backfill |
| 4 | `projects.yaml` / `dossier.json` | 条目加同名四键 | 中：`save()` 会重写文件 |
| 5 | 新增 REST | `GET /api/devices`、`POST /api/devices/pair`、`PATCH /api/devices/{id}/scopes`、`POST /api/devices/{id}/sync` | 低（新增不改旧） |
| 6 | `apps/desktop/src/types.ts` | `ProjectFolder` 追加 `uid?`；新增 `PeerDevice` 类型 | 中：前端类型冻结 |
| 7 | `state.db` `sessions` | 加 `lease_owner/lease_until/lease_epoch` + 新建 `session_oplog`（S2，**已落地**，详见 §十一） | 高：核心表 |

---

## 九、明确否决的路线

| 路线 | 否决理由 |
|---|---|
| Syncthing 直传 `state.db` / 整个数据目录 | SQLite 双写必坏，仓里已降级过 |
| 中心化服务器做真源 | 违背离线可用，还得养服务器 |
| cr-sqlite / PowerSync / ElectricSQL | 全套 CRDT，自增主键是死结，改造面远大于收益 |
| 配置文件字段级三方合并 | 收益低、语义模糊，用户看不懂；整条 LWW 已够 |
| 只同步「当前活跃会话」 | 一切换就撕裂 |
| 实时态塞进 oplog | 产生幽灵任务状态 |

---

## 十、遗留与风险

1. **backfill 是最大工程风险**：存量 `projects.db` / `projects.yaml` / `mounted_folders.json` 全部无 uid/rev，首次启动需一次性补齐，且必须幂等、可重入。
2. **`projects.yaml` 被 `save()` 整体重写**，镜像写回必须走 registry 的正式写路径，不能直接改文件。
3. **附件路径跨设备**：消息里的本地绝对路径在另一台机器上无效。S2 前留路径字符串；与挂载联动时按 `device://path` 解析，由 `MountedFolderEnvironment` 兜底。
4. **两端 Agent 不是同一进程**：配置对称 ≠ 运行态对称。运行中任务只在设备卡片上标注，不做接管（S2 之后再议）。
5. **首次全量体积**：几百会话全推需定压缩/按需策略，S2 内解决。

---

## 十一、S2 会话租约（已落地）

租约只回答一个问题：**这个会话现在归哪台设备写**。读永远不受限，写只有一个主。

### 11.1 存储

| 位置 | 内容 |
|---|---|
| `sessions.lease_owner` | 持有方 `device_id`，`NULL` = 无人持有（单机常态） |
| `sessions.lease_until` | 租约到期时刻（epoch 秒） |
| `sessions.lease_epoch` | **会话级单调** fencing token，换主 +1，合并取 `max` |
| `session_oplog` | `(id, session_id, kind, device_id, epoch, ts, payload_json)`，kind ∈ `lease.acquire/renew/takeover/release/reclaim` |
| `idx_sessions_lease_until` | 部分索引（`WHERE lease_owner IS NOT NULL`），只为回收扫描存在 |

存量库加列走 `_reconcile_columns()` 声明式 diff，不做版本门控。

### 11.2 三条策略

1. **接管**：对端租约过期后不立即抢占，再等一个 grace 窗口（默认 2 个心跳或 30s）。过期即抢会让「对方只是卡了一下」变成无声抢锁。
2. **僵尸回收**：断网设备留下的租约不清空就算，而是写一条 `lease.reclaim` 进 oplog，由下一次 sync 异步带回对端——否则它回来时会以为锁还在自己手里。
3. **epoch 递增**：本地单调递增，与 oplog watermark 解耦。watermark 合并会回退，epoch 一旦回退，旧主的写入就会重新通过 fence。

### 11.3 本机身份

`$PLOBI_HOME/device_id`，首次使用生成 uuid4，权限 0600，之后只读。

不用机器指纹：改主机名/换主板会让本机变成「陌生设备」，把自己正写的会话锁在门外；文件落盘则可预测——重装或删配置才换身份，且旧租约仍按 TTL + grace 回收。文件损坏就地重写，不留「每次启动换一个新身份」的暗坑。

### 11.4 接线

| 时机 | 动作 |
|---|---|
| `prompt.submit`（会话行建好之后） | `try_acquire_session_lease`，失败只记 `lease_conflict`，不抛错 |
| 任何消息落库 | `append_message` / `_insert_message_rows` 在同一事务内做 fence 校验，非持有方抛 `SessionLeaseLostError` |
| 心跳（默认 40s = TTL/3） | 续租；每 3 次心跳跑一次 `reclaim_expired_session_leases` |
| 会话关闭 | `release_session_lease`，让对端不必等 TTL + grace |

TTL 默认 120s，grace 30s；心跳周期必须显著小于 TTL，复用 300s 空闲回收 tick 会让本机把自己续成过期。

### 11.5 降级约定

- `lease_owner` 为空 → 所有写入放行（单机路径零成本）。
- 本机身份取不到 → fence 放行。身份子系统坏掉不能演变成「整库一条消息都写不进去」。
- 写入被 fence 拒绝 → 该轮不落盘、不重试，标 `_session_lease_lost`，呈现为「会话正在另一台设备上继续」。

### 11.6 前端表现

`prompt.submit` 的回执带 `lease`：`{held, owner, owner_name, lease_until, epoch, reason}`。

- `held=true` → 前端写 `$sessionLeaseHolder = {sessionId, name}`，弹一条 warning 通知（文案 `sessionLeasedTitle` / `sessionLeasedMessage`，`{device}` 用 `owner_name`，取不到则用 `sessionLeasedUnknownDevice`），并禁用输入框。
- 锁不跨会话：`activeSessionId` 一变化就清空 `$sessionLeaseHolder`，否则用户只能重启客户端才能换个会话继续干活。
- 回执缺 `lease` 字段（旧网关）→ 前端不改任何状态，保持纯单机行为。
