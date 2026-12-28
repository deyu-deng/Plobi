---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: 8eedff1fe7e84c1d5b90a145153aac3c_87fa0b4c01c111f292fc5254008d8a86
    ReservedCode1: /VwACOJrk0C2asgo13iUIYA2vxmBThjEtgwO/UvNafgJ6pIG9XMt+qmp3Su3QSCIqckDYMV5YMhOPJCJe38UApW25pkjjQ61mSIoP4wawHQWPLLDY2F7tnzEYbaWBhgOInZXvrkFRC7PMVbr7tQYB2bL+ExDk4piG9DIbBhmYmvrZSK04Q4bKEilsu4=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: 8eedff1fe7e84c1d5b90a145153aac3c_87fa0b4c01c111f292fc5254008d8a86
    ReservedCode2: /VwACOJrk0C2asgo13iUIYA2vxmBThjEtgwO/UvNafgJ6pIG9XMt+qmp3Su3QSCIqckDYMV5YMhOPJCJe38UApW25pkjjQ61mSIoP4wawHQWPLLDY2F7tnzEYbaWBhgOInZXvrkFRC7PMVbr7tQYB2bL+ExDk4piG9DIbBhmYmvrZSK04Q4bKEilsu4=
---

# 日志体系

桌面端每个进程都把结构化记录写到 `<plobi_home>/logs`，也就是 macOS 上的
`~/Library/Application Support/com.plobi.desktop/logs/`。

## 文件

| 文件 | 写入者 | 内容 |
| --- | --- | --- |
| `desktop.log` | `plobi-shell` | 宿主生命周期：启动、初始化失败、后端拉起的全过程、后端意外退出 |
| `gateway.log` | `plobi gateway` 子进程 | 网关启动、监听地址、关闭信号、启动失败原因 |
| `gateway.stderr.log` | `plobi-shell`（重定向） | 网关子进程原始 stdout/stderr，兜住任何没走日志接口的输出 |
| `errors.log` | 两者共享 | 所有进程的 `WARN`/`ERROR` 记录镜像，日常排障先看这个 |

行格式固定为 `YYYY-MM-DD HH:MM:SS [LEVEL] 消息`，级别标签补齐到 5 字符以便
`tail` 对齐；`plobi gateway` 子进程的输出经 `relay()` 转发时，行首会带
`[gateway]` 或 `[backend]` 前缀。

## 保留策略

`plobi-core/src/logging.rs` 里：

- 单个文件超过 8 MiB 触发轮转，活文件始终保留 `<stem>.log` 这个名字（
  `plobi_fs::resolve_logs_target_with_log_dir` 按这个名字查找，改名会让
  "显示日志"按钮退化成一个空目录）。
- 归档命名 `<stem>.YYYY-MM-DD.log`，同日多次轮转追加 `-1`、`-2`……，上限 99 个。
- 归档超过 7 天在下次轮转时清理。

## 为什么不用 `tracing` / `env_logger`

调用点只有个位数，`tracing-subscriber` 会增加三四个 crate 的编译时间。时间戳复用
依赖图里已有的 `jiff`（`trash` 带进来的）。等到需要 span、结构化字段或
动态过滤级别时再迁移。

## 为什么不用 `std::eprintln!`

安装版 bundle 的 stderr 指向 `/dev/null`。0.5.0 之前 `crates/shell` 里唯一的
`eprintln!("eager backend start failed: ...")` 因此在用户的机器上等于消失，
现场只能看到"窗口空白"。任何需要事后追查的信息都必须落文件，不要只写 stderr。

## 0.5.0 的教训

Python 版的 `plobi_logging` 与配套测试在去 Python 化时被删除，Rust 侧没有等价实现，
结果整个 0.5.0 不产生任何日志：目录里 `agent.log`、`gui.log`、`gateway.log` 等文件的
mtime 全部停在升级之前，"显示日志"按钮因为 `desktop.log` 不存在而退化成打开目录本身。
`crates/core/tests/logging_init.rs` 是这条回归的守门测试。
*（内容由AI生成，仅供参考）*
