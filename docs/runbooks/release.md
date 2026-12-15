<!-- 本文件由 Docs/ 脱敏迁移而来，公开版。 -->
---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: 8eedff1fe7e84c1d5b90a145153aac3c_4e91270feff211f1afe3525400ffa3eb
    ReservedCode1: 4lpjr/nW7VtQg1nhbwzpkJbk69zCJML7JpoxjL/88Ur6s9eFEJXvoJezqFlLlcQj926T8xl+INmBraUtENfrp3OFO3iPLqVrieqjCEz8M7inUzmtPq7Wvk8M5ihLYP0YnZjA9Z6BCOJBOr+FV/oohlgb7FwYOyi4ZzEE2TBVVEoo5a3YAHYdIDpArqs=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: 8eedff1fe7e84c1d5b90a145153aac3c_4e91270feff211f1afe3525400ffa3eb
    ReservedCode2: 4lpjr/nW7VtQg1nhbwzpkJbk69zCJML7JpoxjL/88Ur6s9eFEJXvoJezqFlLlcQj926T8xl+INmBraUtENfrp3OFO3iPLqVrieqjCEz8M7inUzmtPq7Wvk8M5ihLYP0YnZjA9Z6BCOJBOr+FV/oohlgb7FwYOyi4ZzEE2TBVVEoo5a3YAHYdIDpArqs=
---

# 发版（桌面端 0.3.x 起）

> **一句话**：发版只有一条路——**改号 → 写两份说明 → 本地自检全绿 → 合进 main → 在 GitHub 点名那一笔 → 出包 → 换正文挂附件 → 回头核资产**。
> 任何"直接 `git tag` + `git push`"都是绕过门，不是捷径。
>
> **本手册只管「怎么走」，不管「这一版写什么」。** 章节能独立读，卡在哪一步就只看那一步。

## 0. 四条入口（只认这四个，别去翻别的文档）

| 要干什么 | 用哪个 |
| --- | --- |
| 改版本号（七处一处真源） | `scripts/plobi/bump_version.py` |
| 发版就绪闸（版本号/发布日/两份说明/远端号冲突） | `scripts/plobi/release_readiness.py` |
| 点名 commit 打 tag 发版 | `.github/workflows/release-one-click.yml` |
| 说明正文怎么写、什么词不能进 | `docs/plobi/releases/README.md`（仓内，跟着 tag 走） |

发出去之后核资产：`scripts/plobi/verify_release_assets.py`。

这五个东西在仓库里都**已经存在**（2026-12-04 实测）。缺的从来不是工具，是入口——
以前没有任何一份文档把它们串成一条路，于是每个新 Agent 都得自己从 workflow 里反推，
反推错了就把"CHANGELOG 没补版本"当成发版阻断（那不是门，见 §3 坑 2）。

## 1. 开工前五件事（缺一件就别开）

| # | 条件 | 怎么查 | 红了的后果 |
| --- | --- | --- | --- |
| 1 | 工作区干净 | `git status --porcelain`（空） | 未提交的改动 CI 看不见；本地绿 ≠ 发出去绿。实测有过 405 个文件没提交、`dist/` 还是两天前旧产物的局面 |
| 2 | 后端测试绿 | `scripts/run_tests.sh`（~17–33 分钟，逐文件隔离） | CI 的 `test-suite` 只跑这一套，并与 `ci/known-test-failures.yml` 基线比对，新红直接挡 |
| 3 | **前端测试绿（CI 没有这道门，必须人跑）** | 见下方 §1.1 | 没有任何 workflow 覆盖它，红着也能发出去 |
| 4 | 七处版本号一致 + 发布日合规 | `python scripts/plobi/bump_version.py --check` | 就绪闸红，"发出去的包装的是上一版、说明写的是这一版" |
| 5 | 两份说明都在且过门 | `python scripts/plobi/release_readiness.py --version X.Y.Z --require-remote` | 就绪闸红 / one-click 不开工 |

### 1.1 前端测试怎么跑（这一步最容易卡死）

```bash
export PATH="/opt/homebrew/bin:$PATH"     # 必须：见 §3 坑 1
cd apps/desktop
npx tsc -p . --noEmit && npx tsc -p tsconfig.electron.json --noEmit   # 类型检查，CI 也没有
npx vitest run --environment jsdom --maxWorkers=4                     # 全量，约 1 分钟
```

**存量基线（2026-12-04 实测，干净 HEAD 上同样红，不是回归）**：3081 个用例，19 红，集中在 4 个文件——
`src/i18n/retired-words.test.ts`(1)、`src/app/shell/monitor-faces.test.tsx`(1)、
`src/components/assistant-ui/tool/fallback-model.test.ts`(1)、
`src/app/session/hooks/use-prompt-actions/index.test.tsx`(16)。

判新红的方法：**比这四个文件多出来的**才叫新红。要确认某条是不是本轮引入，别猜——
把这一批文件在干净树上再跑一遍即可：

```bash
git worktree add /tmp/wt-base HEAD --detach
ln -sfn "$PWD/node_modules" /tmp/wt-base/node_modules
ln -sfn "$PWD/apps/desktop/node_modules" /tmp/wt-base/apps/desktop/node_modules
cd /tmp/wt-base/apps/desktop && npx vitest run --environment jsdom <那批文件>
git worktree remove /tmp/wt-base --force
```

两边都红 = 存量；只有工作区红 = 你这轮弄坏的，先修再说发版。

## 2. 步骤（照着敲）

### Step 1　改号：只跑一个脚本

```bash
python scripts/plobi/bump_version.py 0.3.6 --date 2026-12-05
```

七处由 `release_readiness.py` 的 `PLACES` 管，**不要手改**：

| 文件 | 字段 |
| --- | --- |
| `plobi_cli/__init__.py` | `__version__`（源）、`__release_date__` |
| `pyproject.toml` | `version` |
| `apps/desktop/package.json` | `version` |
| `package-lock.json` | `apps/desktop` 节点里的 `version` |
| `acp_registry/agent.json` | `version` |
| `acp_registry/agent.json` | uvx 钉 `plobi-agent[acp]==X.Y.Z` |
| `uv.lock` | `plobi-agent` 的 `version` |

脚本改完自己复核一遍，不一致当场红。退出码 0 = 七处一致。

### Step 2　写两份说明（人写，脚本不生成）

- 中文正文：`docs/plobi/releases/vX.Y.Z.md`（发布页正文，顶部一行中英互跳）
- 英文附件：`docs/plobi/releases/Plobi-X.Y.Z-release-notes.en.md`（文件名就是发布页上的资产名，**必须与正文那行链接逐字一致**）

写法、语域、禁词、条目形状看 `docs/plobi/releases/README.md`。它自己写明那是**门**：
`notes_register_problems()` 会拦口语词、营销词、称呼读者的句子、内部措辞。改文案时门会先红。

### Step 3　本地过闸（三道，全绿再提交）

```bash
python scripts/plobi/bump_version.py --check                                  # 七处 + 发布日
python scripts/plobi/release_readiness.py --version 0.3.6 --require-remote    # + 两份说明 + 远端无此号
python scripts/release.py --notes-file docs/plobi/releases/v0.3.6.md \
    --notes-en-file docs/plobi/releases/Plobi-0.3.6-release-notes.en.md       # 干跑：看真会发出去的正文
```

第三条是干跑，**不要带 `--publish`**（见 §3 坑 4）。

### Step 4　提交，推进 main

正常流程：提交 → `push origin main` → 等 CI（`release-readiness` / `arch-gates` / `lint` / `test-suite`）。
one-click 要求那一笔**在 main 上**（祖先判定），没进 main 的树发不出去。

### Step 5　点名发版（唯一正确的打 tag 方式）

GitHub → Actions → **Release (name the commit, gate, tag, verify)** → Run workflow：

- `version`：`0.3.6`
- `commit`：**人认定的那一笔 SHA**（必填，不许默认 main 头）

它内部按序做四件事，任一不过就停：解析 commit → 必须是 main 的祖先 → 等**该 commit** 的
`test-suite` 变绿 → 跑就绪闸 → 只推 `v0.3.6` 这一枚 tag → 等 `release-desktop.yml` 出三平台包。

它**不改文件、不推 main**。版本号那一笔由人走 Step 4 合进去。

### Step 6　换正文 + 挂英文附件

流水线建的 Release 正文是自动凑的，不是仓里那份手写中文。包出齐之后换：

```bash
gh release edit v0.3.6 --notes-file docs/plobi/releases/v0.3.6.md
gh release upload v0.3.6 docs/plobi/releases/Plobi-0.3.6-release-notes.en.md
```

### Step 7　回头核（别省）

```bash
python scripts/plobi/verify_release_assets.py --tag v0.3.6
```

它专门核三类历史事故：只有 win 的包 / 正文是自动凑的英文清单 / 英文附件没挂上导致链接 404。
`gh release create` 退出码 0 只说明"发布成功了"，不说明"发布齐了"。

## 3. 六个会踩的坑（都是真踩过的）

| 症状 | 真因 | 怎么办 |
| --- | --- | --- |
| `Error: Cannot find native binding`（vitest 起步即死，还提示 `@rolldown/binding-wasm32-wasi` 缺失） | 不是缺包，也不是签名损坏。是**当前 node 进程与 .node 的 Team ID 不匹配**：Marvis 内嵌 node 带腾讯 TeamID `88L2Q4487U` + hardened runtime，`@rolldown/binding-darwin-arm64` 是 adhoc 签名（`TeamIdentifier=not set`），dlopen 被 library validation 拒 | `export PATH="/opt/homebrew/bin:$PATH"` 用 brew 的 node（adhoc，可加载 adhoc）。别去 `npm ci` 重装、别去重签 .node——都对不上 |
| 以为 `CHANGELOG.md` 没补 0.3.3–0.3.5 是发版阻断 | **CHANGELOG 不是门**。门只认 `docs/plobi/releases/` 的两份说明 | 照 §1 第 5 条跑就绪闸，闸说什么才算什么；CHANGELOG 属仓库卫生，可以顺手补，别拿它挡发版 |
| `git push --tags` | 会把别人删掉的 tag 复活，推出不该存在的号 | 只推这一枚：`git push origin vX.Y.Z`。one-click 内部也是这么做的 |
| `python scripts/release.py --publish` | 它自己 `gh release create`，与流水线那句撞车，谁先到谁顶掉对方，**输的那条通常带着安装包** | 要它参与就别带 `--publish`，出包只交给流水线 |
| 手动 `git tag` 后手动 push | 绕过"这一笔 CI 必须绿"，还可能和 one-click 抢同一个号 | 一律走 Step 5 |
| 前端测试红了就以为是本轮引入 | 存量 19 红长期存在（§1.1） | 用 §1.1 的 worktree 对比法定性，别猜 |

## 4. 本手册不覆盖的东西

- **签名与凭据**：`PLOBI_WIN_CSC_LINK` / `PLOBI_MAC_CSC_LINK` / `PLOBI_MAC_CSC_KEY_PASSWORD` / `APPLE_API_KEY` / `APPLE_API_ID` / `APPLE_API_ISSUER` 由仓库设置管，Agent 不碰、不打印、不猜。
- **这一版写什么**：条目取舍、版本号定几、点名哪一笔，都是人的判断（流水线注释原话："人还欠的两件"）。
- **装好的那份应用**：那是用户的，不在 dev 树里重打包，见 `AGENTS.md` §0 规则 11。
*（内容由AI生成，仅供参考）*
