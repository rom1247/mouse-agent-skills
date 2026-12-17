---
name: openspec-ff-plan
description: explore 讨论后的一站式规划工作流：先执行 openspec-finalize-explore 收口（explore.md 证据 + 判级落盘），同会话内继续执行 openspec-ff-change 创建全部产物（design 按判级与分级模板生成，补 proposal/specs/tasks）。当用户在讨论后说「收口并落产物」「一站式出方案」「保存讨论并生成全部产物」或要求从探索直接推进到完整 change 时使用；已收口（explore.md 已含判级结论）或无讨论上下文时直接用 openspec-ff-change。
metadata:
  version: "1.0.0"
---

# FF Plan

explore 讨论后的一站式规划：**finalize-explore → ff 两步串联**，在同一会话内完成。

**为什么优先同会话**：判级与 design 写作原料都依赖讨论上下文——同会话串联判级发生在上下文最全的时刻，design 生成紧随其后零衰减；被中断（额度窗口、人为停止）或跨会话拆开跑时只剩 explore.md 承接（可用但有补齐成本），已落盘产物均为有效进度，重跑本技能经第 0 步检测从缺失产物续跑，不视为失败。跨会话且已收口的场景同样由第 0 步检测识别，跳过收口直接快进。

---

## 执行流程

### 第 0 步：收口状态检测

确定 change name（用户传入优先；未传时用 `openspec list --json` 找「有 explore.md 且产物未齐（proposal/specs/design/tasks 任一缺失）」的活跃 change 推断，多个则询问用户），然后检查 `openspec/changes/<name>/explore.md`：

| 状态 | 判定 | 动作 |
|---|---|---|
| explore.md 不存在，且本会话有探索讨论 | 未收口，有原料 | 正常执行第 1 步 |
| explore.md 不存在，且本会话无讨论上下文 | 未收口，无原料 | 停止并提示：回原讨论会话运行本技能，或直接用 openspec-ff-change（design 靠 rules 引导但无原料包） |
| explore.md 存在，且第 8 节「判级结论」完整（级别+理由） | 已收口 | 跳过第 1 步，直接第 2 步 |
| explore.md 存在，但无判级结论 | 未收敛退路产物（讨论未拍板） | 提示用户补决策：当场拍板则在 explore.md 末尾**追加**判级结论节（注明补充时间）后继续第 2 步；用户未拍板则停止 |

硬约束：**已存在的 explore.md 不得重写**（拍板结论是权威快照）；仅「补决策」场景允许末尾追加，且注明补充来源与时间。

**未收敛产物的补收链**（上表第 4 行的展开）：

1. 查 explore.md 元信息「原始会话」标识——**有**且运行环境支持读取历史会话（如 ZCode 的 ReadSessionContext）→ 按「判级 / 拍板 / 决策理由」聚焦检索原始会话：
   - 检索到明确拍板 → 将决策与理由**追加**进 explore.md（注明「补充自原始会话」+ 日期），补写第 8 节判级结论后继续第 2 步
   - 检索到讨论但无拍板，或读取失败（环境不支持 / 会话已清理）→ 转提示用户补决策
2. 标识为「未获取」或缺失 → 直接提示用户补决策
3. **权威边界**：从原始会话补「决策与理由」可采信（等同拍板表）；「事实类原料」（调用链 / 实现位置线索）只作勘察方向的参考，以当前代码定向勘察为准，不得直接写入 design

### 第 1 步：执行 openspec-finalize-explore

调用 `openspec-finalize-explore` 技能完成收口，产出：

- `openspec/changes/<name>/explore.md` — 八节证据（拍板表/调研事实库含实现位置线索/横切事实/现状上下文图/被否决路线/开放问题）
- 判级结论已落盘（第 8 节：级别 + 理由 + 用户立场）
- change 目录已建（`openspec new change`）

若收口遇到「未收敛退路」（讨论无明确拍板）：就此停止，不进入第 2 步，向用户说明待决事项。

### 第 2 步：执行 openspec-ff-change

调用 `openspec-ff-change` 技能的完整流程（含其全部前置守卫），创建全部产物：

- change 已存在 → 走其「已存在则继续」守卫，直接进入 status → instructions 循环
- **design 由 ff 生成**：`openspec instructions design` 下发的 config rules（分级模板优先 / explore.md 必读 / 权威快照 / 缺料补勘）会引导 agent 读取第 1 步的判级结论与原料，按对应分级模板撰写 design.md（首行级别标注应与 explore.md 判级结论一致）
- 产物顺序与完整性完全遵循 ff 技能定义
- 全部产物落盘后执行 `openspec validate --strict` 校验结构合规，不通过则当场修复直至通过

### 约束

- 两步优先同会话串联执行；被中断或额度耗尽时，已落盘的产物（explore.md/proposal/specs 等）均为有效进度，重跑本技能经第 0 步检测从缺失产物续跑，不得重写已存在产物
- 本技能是编排层：两个被编排技能内部的守卫（store 选择、project check、收敛退路等）原样生效，不绕过不简化
- 输出总结时注明两步各自产物与判级级别，供用户核对

---

## 与相关技能的分工

| 场景 | 用哪个 |
|------|--------|
| 讨论刚结束，想从收口到产物一次跑完 | 本技能（openspec-ff-plan） |
| 讨论结束，只想先保存证据与判级 | openspec-finalize-explore |
| 已收口（explore.md 已含判级结论）或无讨论上下文的新需求 | openspec-ff-change |
| 实施已创建的 change | openspec-apply-change |
