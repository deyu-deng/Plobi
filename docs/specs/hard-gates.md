<!-- 本文件由 Docs/ 脱敏迁移而来，公开版。 -->
# 代码级架构硬约束（防 Agent 新建 / 复活自写组件）

> **状态**：测试守卫 + **git pre-commit + GitHub Actions**（2026-09-03）  
> **配套**：[`ui-master.md`](ui-master.md) §3.5（文字铁律）+ 本文件（**不跑也过不了**）

---

## 0. 诚实结论

| 层级 | 以前 | 现在 |
|------|------|------|
| 文档 / Prompt | 有（§3.5） | 仍有 |
| 单元测试守卫 | 几乎没有 | FE vitest + BE pytest |
| 不跑测试也能 commit | 能 | **pre-commit + GitHub Actions 拦** |

Agent **仍可能**先新建文件；但只要跑测试 / CI，**会红**，你不必通读 diff 才能发现。

---

## 1. 前端硬闸

**文件**：[`architecture.guard.test.ts`](../../apps/desktop/src/app/console/architecture.guard.test.ts)

**会失败的情况**：

- 复活 `left-rail.tsx` / `right-rail.tsx` / `right-views.tsx` / `subagent-list.tsx` / `workbench.tsx`（及对应 test）
- 复活 `console/index.tsx`（ConsoleHome）
- 出现 `New*Rail` / `ConsoleSidebar` / `console-v2` / `l1-shell` / `l2-shell`
- console 域出现第二个 `useIncrementalExternalStoreRuntime` 持有者

**命令**：

```powershell
cd <repo-root>\apps\desktop
npm run test:arch
```

---

## 2. 后端硬闸

**文件**：[`test_console_arch_guard.py`](../../tests/plobi/test_console_arch_guard.py)

**会失败的情况**：

- `plobi/console/` 出现除 `__init__.py` / `router.py` 以外的 `.py`
- 复活 `service.py` / `usage.py` / `*_service.py` / `chat_api.py` / `credential_bridge.py` / `registry_v2.py`
- 出现 `plobi/console_v2`、`plobi/api`、`plobi/agents_api` 目录

**命令**：

```powershell
cd <repo-root>
.venv\Scripts\python.exe -m pytest tests/plobi/test_console_arch_guard.py --basetemp=.pytest-run -q
```

---

## 3. 你怎么用（焦虑时）

本机一次跑完：

```powershell
cd <repo-root>
.venv\Scripts\python.exe scripts\check_arch_gates.py
```

红了 = 本 WP 不合格，先回滚再建。再加收工门禁：`git show --name-status --diff-filter=A`。

---

## 4. 不跑测试也过不了（本步新增）

### 4.1 Git pre-commit（本机）

```powershell
cd <repo-root>
.venv\Scripts\python.exe scripts\install_arch_hooks.py
```

之后每次 `git commit` 会跑 `check-docs.sh` + `check_arch_gates.py`。Agent 用 `--no-verify` 仍能绕过本机钩子，所以还有 CI。

紧急跳过（**Agent 禁止使用**）：`SKIP_ARCH_GATES=1`

### 4.2 GitHub Actions

[`arch-gates.yml`](../../.github/workflows/arch-gates.yml) 在 `push`/`pull_request` 到 `main`/`master`/`windows` 时必跑前后端守卫。`--no-verify` 过不了 PR。

---

## 5. 仍做不到的（别指望测试全包）

- 「复制 sidebar 逻辑到新合法文件名」→ 文件名不在黑名单则可能漏过（需靠 review + §3.5）
- 改底座破坏质感但没新建文件 → 测试不管
- 纯本地 commit 且 `--no-verify` 且不 push → CI 管不到（你不要合这种 PR）

---

## 修订

- 2026-09-03：初版。落地 FE vitest + BE pytest 架构守卫。
- 2026-09-03：加 `scripts/check_arch_gates.py`、git pre-commit（`install_arch_hooks.py`）、GitHub Actions `arch-gates.yml`。前端守卫文件曾丢失，已恢复。
