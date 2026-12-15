<!-- 本文件由 Docs/ 脱敏迁移而来，公开版。 -->
---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: 8eedff1fe7e84c1d5b90a145153aac3c_4872feb5e98411f1afe3525400ffa3eb
    ReservedCode1: V1kWNObAO/F/28UHErzcIh8rQ7DqPDcIAYMmJF+rCnGQmavhMM+c6XvWHl02QQ0rupfoObOJ2zIqQ5fZM2p6sXb3ItgPPBlvwWjPpjEOiIlXvjt6E01viOGBL0rXBysGiJTpMFgGD9qUtHf7lHFsfZBYSGzbA3uZMGGNLLIH0ZbGzFK9opP62AYgtfc=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: 8eedff1fe7e84c1d5b90a145153aac3c_4872feb5e98411f1afe3525400ffa3eb
    ReservedCode2: V1kWNObAO/F/28UHErzcIh8rQ7DqPDcIAYMmJF+rCnGQmavhMM+c6XvWHl02QQ0rupfoObOJ2zIqQ5fZM2p6sXb3ItgPPBlvwWjPpjEOiIlXvjt6E01viOGBL0rXBysGiJTpMFgGD9qUtHf7lHFsfZBYSGzbA3uZMGGNLLIH0ZbGzFK9opP62AYgtfc=
---

# 会话历史跨设备续聊（Session History Sync）

> 状态：**方案部分落地**（2026-12-02 与代码对齐）。S2「会话租约」已实现并接线到网关与前端；S1「消息 oplog 追平」与 S3「全量 / 分叉」仍是提案。
> 代码真源：`plobi_state.py`（租约 + `session_oplog`）、`tui_gateway/server.py`（心跳与下发）、`apps/desktop`（只读态与提示）
> 定位：specs
> 关联：[multi-device-folder-mount.md](multi-device-folder-mount.md)（共用设备配对与连接层）、`Docs/specs/architecture.md`
> 一句话：**不是把 state.db 传过去，是给消息流加 oplog 做增量追平 + 用租约把"同时写"这件事消灭掉。**

---

## 1. 需求

> 同步聊天记录 — 就是我换台设备接着聊。

拆成三条可验收的行为：

1. 在 A 设备聊过的会话，到 B 设备能读到**完整**消息（含工具调用、 reasoning、时间顺序）。
2. 在 B 设备继续聊，新消息追加在原会话上，回到 A 设备能看到。
3. 会话不被撕裂：不会出现"一段在 A 一段在 B 各自为政"的错乱时间线。

---

## 2. 真源定位（先分清什么必须同步、什么可以丢）

| 数据 | 位置 | 性质 | 是否必须同步 |
|---|---|---|---|
| `sessions` 表 | `state.db` | 会话元数据（模型、cwd、tokens、cost、agent_id、archived） | **必须** |
| `messages` 表 | `state.db` | 消息流（role/content/tool_calls/reasoning/timestamp） | **必须** |
| `session_model_usage` | `state.db` | 分摊计量 | 必须（可重算，但同步更省事） |
| `messages_fts` / `messages_fts_trigram` | `state.db` | 全文索引，rowid 绑 messages.id | **不同步，重建**（已有 rebuild 逻辑，`plobi_state.py:674`） |
| `response_store.db` | 独立 | gateway 响应缓存，`accessed_at` 参与 LRU，会主动淘汰 | **不同步**（丢了只影响工具 payload 复用与 token 命中） |
| `memory_store.db` | 独立 | 全息记忆事实/实体 | 另案（属"Agent 信息合并"，不是聊天记录） |
| `projects.db` | 独立 | 项目与 folders | 另案（与多端挂载耦合） |
| `kanban.db` / `verification_evidence.db` | 独立 | 看板 / 校验证据 | 另案 |

> 把 `response_store.db` 划出去是省事的关键：它是**可淘汰缓存**（`get()` 会刷 `accessed_at`，
> JSON 坏了直接 evict），本来就不保证长期存在，没有同步价值。

---

## 3. 三个结构性障碍（都是真问题，绕不过）

### 3.1 `messages.id` 是本地自增

```sql
CREATE TABLE messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,   -- ⚠️ 双端从 1 开始，必然对撞
  session_id TEXT NOT NULL REFERENCES sessions(id),
  ...
  timestamp REAL NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  compacted INTEGER NOT NULL DEFAULT 0
)
```

同一会话在两端各追加消息 → 两边 `id=1,2,3...` 指向不同内容。**行级并集直接做会串内容。**

### 3.2 `active` / `compacted` / `rewind_count` 是可变状态

对话本身是追加的，但 rewind（回退）会把消息 `active=0`、session 的 `rewind_count` 递增。
这是**唯一会让"已存在消息"被改的语义**，也是合并时真正需要定序的地方。

### 3.3 FTS 索引绑 rowid

`messages_fts(rowid, content)` 靠 `messages.id` 关联。重映射 id 后索引失效，必须整段 rebuild
（仓里已有 `rebuild_state_db_fts` 一类逻辑，可复用，不是新工作）。

---

## 4. 方案核心：先把"同时写"消灭，再谈合并

### 4.1 判断

"换台设备接着聊"的真实语义是**串行**。人不会同时在 Mac 和 Windows 上对着同一个会话敲字。

所以先用 **会话独占租约**把并发压成 0，把分布式合并问题降级为增量追平问题。
这一步是整个方案成立的前提，也是成本最低的一步。

### 4.2 租约设计（**已实现**）

```sql
-- 三列已进 SCHEMA_SQL，另走 _reconcile_columns() 声明式补列，存量库无需版本门控
lease_owner TEXT,                          -- 持有方 device_id；NULL / 空串 = 无人持有
lease_until REAL,                          -- 到期时刻（epoch 秒）
lease_epoch INTEGER NOT NULL DEFAULT 0     -- 会话级单调 fencing token，每次换主 +1，旧主写入拒收
```

关键常量与行为（真源 `plobi_state.py`）：

| 项 | 代码值 | 说明 |
|---|---|---|
| TTL | `LEASE_DEFAULT_TTL_S = 120.0` | 抢到后的有效期（不是 90s） |
| grace | `LEASE_DEFAULT_GRACE_S = 30.0` | **过期 ≠ 可接管**，必须 `now >= lease_until + grace` |
| 心跳 | 默认 40s，`PLOBI_SESSION_LEASE_HEARTBEAT_S` 可覆盖，clamp 10–120 | `server.py:_lease_heartbeat_seconds()` |
| 僵尸回收 | 心跳每 3 tick 调一次 `reclaim_expired_session_leases()` | 只清 grace 已过尽的，不查对端 `last_seen_at` |
| 写入拦截 | `_assert_lease_writer()`（挂在消息写入事务内）/ `check_session_lease_fence()` | 旧主带落后 epoch 回写抛 `SessionLeaseLostError` |

> TTL 取 120s 而不是 90s，是因为心跳默认 40s——留足 3 个心跳的容差，一次网络抖动不至于丢租约。

- 打开会话时 CAS 抢租约：`UPDATE sessions SET lease_owner=?, lease_until=?, lease_epoch=lease_epoch+1
  WHERE id=? AND (lease_owner='' OR lease_until < ? OR lease_owner=?)`
- 持有期间心跳续约（默认 40s 一次；TTL 120s，过期后还有 30s grace）
- 抢不到 → 该会话**只读**，UI 明确显示「另一台设备（设备名）正在使用此会话」
- 主动释放：关闭会话 / 应用退出
- 崩溃：TTL 120s 过期 + grace 30s 后另一台可抢（最坏约 150s）
- 每一次授予 / 续约 / 接管 / 释放 / 回收都落一行 `session_oplog`，供后续同步消费

### 4.3 oplog（增量日志）

#### 4.3.1 已实现：`session_oplog` 是**租约变更日志**

```sql
CREATE TABLE IF NOT EXISTS session_oplog (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    kind TEXT NOT NULL,              -- lease.acquire / lease.renew / lease.takeover / lease.release / lease.reclaim
    device_id TEXT,
    epoch INTEGER NOT NULL DEFAULT 0,
    ts REAL NOT NULL,
    payload_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_session_oplog_session ON session_oplog(session_id, id);
CREATE INDEX IF NOT EXISTS idx_session_oplog_kind ON session_oplog(kind, ts);
```

它是"谁的租约发生了什么"，**不是消息内容的增量日志**；表名是 `session_oplog`，不是早期草稿里的 `sync_oplog`。

#### 4.3.2 未实现：消息级 oplog（S1 设计）

```sql
CREATE TABLE sync_oplog (
  op_id      TEXT PRIMARY KEY,       -- ULID，全局唯一
  device_id  TEXT NOT NULL,          -- 产出的设备
  hlc        TEXT NOT NULL,          -- 混合逻辑时钟 "2026-11-26T14:20:31.123Z-0003"
  table_name TEXT NOT NULL,          -- sessions | messages
  op         TEXT NOT NULL,          -- insert | update
  local_id   INTEGER,                -- 源端 messages.id（insert 时用于建映射）
  row_uid    TEXT NOT NULL,          -- 行稳定标识（会话/消息的跨端 UUID）
  payload    TEXT NOT NULL           -- 该行的 JSON 快照
);
CREATE UNIQUE INDEX idx_oplog_hlc ON sync_oplog(hlc);
CREATE TABLE sync_watermark (peer_device_id TEXT PRIMARY KEY, applied_op_id TEXT);
CREATE TABLE msg_uid_map (uid TEXT PRIMARY KEY, local_id INTEGER NOT NULL);
```

以下三张表**目前代码中并不存在**（`plobi_state.py` 里 CREATE TABLE 计数为 0），是落地 S1 时要新建的设计：

**改动面**：`plobi_state.py:3762 def append_message(` 是唯一写入点（INSERT 在 :3838），
在同一个事务里补写一条 oplog 即可。rewind / compact 的 UPDATE 也要挂同样钩子（数量可控）。

### 4.4 追平流程（S1，尚未实现）

1. 连接对端（复用多端挂载的 Device 配对与连接层，不必另建一套）
2. 交换 watermark：各自报告"我已应用到你哪个 op"
3. 拉取对端 oplog 中 `peer_seq > watermark` 的条目，按 `hlc` 升序
4. 逐条重放：
   - `op_id` 已存在 → 跳过（幂等）
   - `table=messages, op=insert` → `msg_uid_map` 若无该 uid，本地插一行拿新 id，写映射；有则跳过
   - `table=messages, op=update` → 按 uid 找本地行，按 `hlc` 比较决定是否覆盖 `active/compacted`
   - `table=sessions` → 按 `uid`（session_id）upsert 元数据；**tokens/cost/count 用累加而非覆盖**（两端增量互不重叠），租约字段**不参与同步**（设备本地状态）
5. 批量应用完成后：重建 FTS 索引，更新 session 的 `message_count` 等派生字段
6. 推进 watermark

### 4.5 分叉（罕见但要兜）

触发条件：租约过期 → 另一端抢到并写入 → 原设备重连后发现自己在过期期间也写了同一会话。

策略：
- 检测：同一 session 存在两段 hlc 区间重叠、且 device_id 不同的 insert
- 处理：**不自动编织成一条时间线**（会错乱因果），标记 session 为 `forked`，
  UI 按设备分段展示（"Windows 上 14:20 之后" / "Mac 上 14:25 之后"），让用户决定保留哪段
- 不做自动合并的理由：对话有因果依赖（工具调用 → 结果 → 回复），交错后会得到语义垃圾

---

## 5. 明确否决的路线

| 路线 | 否决理由 |
|---|---|
| 直接同步 `state.db` 文件（Syncthing / iCloud / 网盘） | SQLite 双写必坏：WAL 页级撕裂、`-wal`/`-shm` 三件套不同步、并发写锁跨机器失效。仓里 `plobi_state.py:154 _WAL_INCOMPAT_MARKERS` + `apply_wal_with_fallback` 已明确对 NFS/SMB/FUSE **降级**处理，说明底座自己就不信网络盘上的 SQLite |
| 把会话历史搬到中心化 server（改回云端主库） | 与本地优先架构冲突；且要处理离线、要托管用户全部对话，隐私成本高 |
| cr-sqlite / PowerSync / ElectricSQL | cr-sqlite 需加载扩展且每表都要 CRDT 化，`INTEGER AUTOINCREMENT` 主键是死结；后两者绑 Postgres/云服务，与单文件本地库不匹配 |
| 只同步"当前活跃会话" | 表面省事，实际是最容易撕裂的一种：换设备后历史会话看不到，等于功能没做 |

---

## 6. 分阶段

### S1 单会话追平（够用）
- Device 配对（复用多端挂载的 S1）——**已落地**：`plobi_cli/device_identity.py`、`plobi_cli/device_peers.py`
- 消息级 `sync_oplog` + `msg_uid_map` + watermark 三张表——**未建**，见 §4.3.2
- `append_message` 挂 oplog 钩子——**未挂**（当前仍是单点直写）
- 手动触发"同步"或在会话打开时自动追平
- 验收：Mac 聊 10 轮 → 同步 → Win 打开同会话看到 10 轮 → Win 聊 3 轮 → 同步 → Mac 看到 13 轮且顺序正确、工具调用完整

### S2 租约 + 自动追平（租约部分**已实现**，自动追平未实现）
- 租约 CAS + 心跳 + 只读态 UI——已落地（`plobi_state.py` / `tui_gateway/server.py` / `apps/desktop`）
- 应用启动 / 会话打开时自动增量追平（后台，不阻塞输入）——未实现
- 验收：两端同时打开同一会话，后打开者只读且提示设备名；一台强制退出后 TTL 120s + grace 30s（最坏约 150s）另一台可写

### S3 全量与健壮性
- 首次配对全量导入（分批，带进度）
- 分叉检测与 UI
- 压缩会话（compacted 消息）与 rewind 的跨端一致性
- FTS 增量重建优化（避免每次全量）

---

## 7. 待裁定

| # | 问题 | 倾向 |
|---|---|---|
| Q1 | 同步是自动后台还是手动按钮 | 自动（会话打开时），但提供"立即同步"与暂停开关 |
| Q2 | 只读态是否允许排队写入 | 不允许。只读就是只读，避免产生分叉 |
| Q3 | 能否只同步"未归档"会话 | 可以，归档会话按需拉取，控制体积 |
| Q4 | 租约 TTL 90s 是否够 | **已裁定**：TTL 120s + grace 30s，心跳默认 40s（`PLOBI_SESSION_LEASE_HEARTBEAT_S` 可调），崩溃后最坏约 150s 换主 |
| Q5 | 消息里的图片/附件（本地路径引用）怎么跨设备 | 需另定：路径在另一端不存在。M1 先保留路径字符串并标注"仅原设备可用"，后续配合多端挂载解析到原设备 |
| Q6 | `response_store.db` 真的可以不同步 | 是。但用户若在意"工具输出复现"，需要时按需向原设备查询 |

> Q5 是隐藏坑：消息里引用了本地文件的绝对路径，跨设备后这些路径失效。多端挂载做完后，
> 这类引用可以改写为 `device_id://path` 从而仍然可解析——**这是两个能力真正的耦合点**。

---

## 8. 复用与不复用

- **复用**：`state.db` 单写入点（`append_message`）、FTS 重建逻辑、多端挂载的 Device 配对与连接层、
  `apply_wal_with_fallback`（同步过程中的临时库仍要正确处理 WAL）
- **不复用**：`tools/environments/file_sync.py`（那是本地→远端执行的上传模型，与会话增量同步无关）
- **不能碰**：`state.db` 的 `_SECRET_FILE_NAMES` 纪律（`.env` / `auth.json` / `state.db` 属敏感，
  传输必须走配对建立的加密通道，禁止明文落中转）
## 9. 实现现状对照（2026-12-02）

| 能力 | 状态 | 代码位置 |
|---|---|---|
| Device 身份与配对 | 已实现 | `plobi_cli/device_identity.py`、`plobi_cli/device_peers.py` |
| `sessions` 租约三列 + CAS + fencing | 已实现 | `plobi_state.py`（约 2575–2900） |
| `session_oplog`（租约变更日志） | 已实现 | `plobi_state.py:908` |
| 网关心跳 / 僵尸回收 / 下发 `lease` 字段 | 已实现 | `tui_gateway/server.py`（`_lease_payload` / `_acquire_session_lease` / `_release_session_lease` / `_start_lease_heartbeat`） |
| 前端只读态 + 四语提示 | 已实现 | `apps/desktop/src/app/chat/index.tsx`、`store/session.ts`、`i18n/*` |
| 消息级 oplog（`sync_oplog`） | **未实现** | — |
| `msg_uid_map` / `sync_watermark` | **未实现**（表不存在） | — |
| `append_message` 挂 oplog 钩子 | **未实现** | `plobi_state.py` 写入点仍单点直写 |
| 追平重放 / 分叉检测 | **未实现** | — |

*（内容由AI生成，仅供参考）*
