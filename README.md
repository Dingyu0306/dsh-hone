# dsh-hone

DeepSeek Harness 0.4 的实验性「发育层」插件。

它不只保存聊天摘要：把还没长成规则的经验先放进**碎片池**，接近阈值时提醒模型回看、归纳、落位；已经确认的事实留在短、常驻的记忆轨，产品现状和失败记录留在可按需查询的账本。程序只负责记账、计数、触发和送达，合并、裁决与落位仍由模型和用户决定。

适合想自己调 DSH 记忆面、工具面和注意力机制的人。当前按 DSH `^0.4.0-alpha.1` 编写；内部仍然偏实验性，不承诺接口稳定。

## 安装

在 DSH 所在环境：

```sh
dsh plugin --profile desktop add github:Dingyu0306/dsh-hone
```

重启 DSH 后生效。`cordis.patch.yml` 已声明 bundle patch，不需要再把 row 手工写进 profile patch（重复的 id 会让加载器报错）。

运行时数据默认在 `$DSH_HOME/hone`（未设置时为 `~/.dsh/hone`），也可以配置 `memoryDir` 指到别处。仓库不附带任何人的记忆或工作数据；首次启动会从空账本开始。

## 附带技能

插件自带两个通用技能，通过 `dsh-hone-skills` 技能提供器随包进入技能目录，不占用用户自己的 `~/.agents/skills`：

- `optimize`：工具工业设计——让工具名称、参数和返回形状自明，说明书只兜底接口说不出的部分。
- `rule-optimization`（工作优化）：规则、纪律、经验与文档体系的诊断与改造。

同名时用户级技能（rank 500）优先于插件随附技能（rank 600）；两处内容相同，可按需移除本地副本。

## 提供一个工具，五个动作

`memory` 工具注册在现有的工具面上：

| action | 用途 |
| --- | --- |
| `recall` | 看摘要、取全文、列碎片或读程序账本 |
| `remember` | 写入稳定事实，或记一条待发育的碎片 |
| `forget` | 删除条目、删碎片源或清账本行 |
| `work` | 写下 LLM 自己的重复工作判断：proposed / accepted / built / rejected |
| `feedback` | 把任何 DSH 插件面的改进建议（工具、预设、提示词、统计、索引等，含 dsh-hone 自身）交给配置的 memory 插件优化工具会话（插件管理与 GitHub 维护会话，由 `~/.dsh/hone/FEEDBACK_TARGET.txt` 指定） |

稳定轨有 `memory`、`user`、`key`、`session`、`facts`；程序维护的只读流水有 `fragments`、`failures`、`scripts`、`pwsh`、`artifacts`、`work`、`tools`、`signals`（其中 `work` 是 LLM 自己写的判断账本，其余为原始记录/账本）。

`recall target=fragments` 默认只返回紧凑索引（`#N [f-id] 日期 · 召回次数 · 背景摘要｜经验摘要`）。全文用 `ids=<f-id,…>` / `id=<f-id>` 或 `detail=full` 取；支持 `since`、`until`、`filter` 筛选。碎片只有三段：`background`（背景：当时在做什么、遇到什么问题/约束）、`conclusion`（结论：根因是什么、问题怎么解决的）、`experience`（经验：以后同类情况怎么判断/怎么做）；没有 tag、kind 分类字段。碎片有永久 `f-` id，`#N` 只是本次位置。

> **不自动清理**：`fragmentTtlDays` 默认 0（碎片永不过期）、`shapeRetentionDays` 默认 0（流水永不按天删）、`SIGNALS.jsonl` 默认不设上限。记忆只会在 AI 整理后显式 `forget` 时变短。

## 提示词耦合：记忆使用规约

dsh-hone 把提示词当成系统的一部分来维护，而不是只给工具配几句参数说明：

- **系统提示段（`hone:protocol`）**：写明「先看已注入的快照摘要 → 缺全文只按 `id` 取单条 → 禁止拿猜的 `filter/tag` 探路 → 浏览用索引且 `limit≤10`、干活时不整池拉 → 同会话同参只 recall 一次 → 只写会重付代价的短句 → 稳定规则落位后立刻 `forget` 源 → 账本只在提醒触发时查」。
- **工具描述与参数描述**：`description` 写「何时记」；`action`/`target`/`kind`/`tag`/`background`/`conclusion`/`experience` 写清形状、取值与示例，并用 JSON Schema `allOf/if/then` 做条件必填（`remember target=fragments` 必带背景/结论/经验三段；`kind`/`tag` 只用于稳定轨与 facts；`recall` 必带 `target` 或 `id`）。
- **返回即提示**：`recall target=fragments` 的结果附带「记碎片写法」；空结果附「不要换词再猜」的停手提示；`remember` 成功提示池内碎片总数与合并/升格提示。
- **节奏提醒**：连续 30 次工具调用没记过碎片、或一回合 ≥12 次调用后收尾时，附一条 `hintFragmentsDue`。
- 这些文案集中在 `lib/i18n.js`（中英双语），改动后重启 DSH 生效，测试覆盖了契约、告警与提示词要点。

## 自动化信号 hooks（`SIGNALS.jsonl`）

插件监听 DSH 的原生会话事件，把「值得事后提炼的时刻」自动记进 `SIGNALS.jsonl`（`memory recall target=signals`，可用 `filter=` 按 kind 筛），并给模型 `agent.inject()` 一条一行提醒（`inject` 不会唤醒空闲的 driver，提醒会等到下一个真实回合）：

| 触发（session/event） | kind | 自动记录 | 提醒 |
| --- | --- | --- | --- |
| `compaction/summary` + `compaction/end`（无 error） | `compact` | 摘要摘录、被压缩 token 数、模型 | 压缩完提醒把可复用教训 `remember target=fragments`、产品状态 `remember facts` |
| `compaction/end` 后的自动提炼（`compactionExtract` 开启时每次尝试） | `compact-extract` | `detail`=状态 `written/none/skipped/unparsed/error`；`note`=模型与计数；`excerpt`=模型原始返回（`None` 也保留）或原因 | 不额外提醒；用 `memory recall target=signals filter=compact-extract` 逐次验收 |
| `turn/end` 且 `reason.kind` 为 `aborted` / `interrupted` | `interrupted` | 回合号 | 下次工作前提醒：方向错了就把判据记下来（fragments / user），按用户最新的话继续 |
| `feedback/message-put`（rating positive/negative） | `praised` / `scolded` | 备注、类别 | 认可→记可复用的方法/判据；否定→记被纠正的判据 |
| `user/message` 且 `source.kind=user` | `praised` / `scolded` | 用户原话节选、命中词 | 保守关键词判定：明确否定词（「不对」「错了」「谁让你」「别乱」…）判 scolded；≤24 字的短认可（「可以」「好的」「对，就是这样」…）判 praised；其余忽略 |

子 agent 会话不记也不提醒；dsh-hone 自己的 notice / runtime-context 等合成 user 消息不参与分类。

### compact 时顺手提炼（自动、无感）

`compaction/end`（无 error）时，除了记信号和提醒，hook 还会拿刚生成的 checkpoint 摘录用**同一个 provider/model** 再跑一次很小的提炼调用（`purpose: 'dsh-hone-memory-extract'`，`maxTokens: 900`）：有值得记的就只输出 `{"fragments":[{"background","conclusion","experience"}],"facts":[{"tag","content"}]}`（最多 2 条碎片 + 2 条 facts）；没有值得记的就只输出 `None`。返回经校验、按三段全文去重后直接写入 `FRAGMENTS.jsonl` 和 `facts` 轨；**每次尝试都记一条 `compact-extract` 信号**（`detail` 是 `written/none/skipped/unparsed/error`，`note` 写模型和计数，`excerpt` 保留模型原始返回，返回 `None` 也原样可见）。`None`、空数组、解析失败、调用报错都只记录并自动丢弃，不写任何碎片/facts；摘要不足 80 字或缺 LLM 服务记 `skipped`。工作 agent 不占回合、不调工具、也看不到这次调用。配置项 `compactionExtract: false` 可关闭。

## 机制面

- **固定快照**：把会长期影响判断的稳定轨按「会话 → 项目 key → 全局 memory → user」的次序放入 system prompt context。条目多时由 `progressiveDisclosure` 选择摘要或全文，快照有硬上限。
- **碎片发育**：碎片写入 `FRAGMENTS.jsonl`，有稳定 id 和召回计数；`recall` 只累计当页返回的条目。池子接近阈值时发一条事件提醒（按会话记已提醒，互不抢占；每次工具结果也会评估池子），到期清理按「上次召回」而不是创建时间计算。归纳和落位仍由模型读原文后判断；超限汇报里会同时要求对照已有工具/技能/规则，先分清工具功能缺口或错误还是引导面不足，优先改现有描述/提示词/工具，优先删并少加。
- **重复工作判断（LLM 的活）**：程序不再从计数里猜「重复」——相似性靠语义分析。它只把每次手写 pwsh / py 原样记进按天分片的 `PWSH/YYYY-MM-DD.jsonl` / `SCRIPTS/YYYY-MM-DD.jsonl` 并按天计数；当日调用量超阈值时提醒，由模型 `recall target=pwsh|scripts` 读原始样本后自己归类，逐类对照已有工具/技能/规则：先分清工具功能缺口/错误还是引导面不足（入口、描述、示例、规则没让人用对），引导不足先改现有描述/提示词/技能，功能缺口优先改造已有工具，确无载体才考虑新建，整体优先删并、尽量少加；需要立项时用 `action=work state=proposed content=…` 写下对照过的已有工具、理由和替换步骤，再 `accepted / built / rejected`。
- **失败账本与提醒**：失败计数与 `lastFailure` 窗口只用来触发「同工具、同错误码先失败多次再成功」的定向回顾；aborted 不算。不靠猜输出文本判断失败。
- **使用形状流水（pwsh / py）+ 每日用量计数（默认不清理）**：`PWSH/<day>.jsonl` 每次 pwsh 调用原样一条（命令截断）；`SCRIPTS/<day>.jsonl` 每次手写 py 原样一条（`python` 工具内联代码、`python -c`、`python x.py`；`kind: inline|script`、`command` 记来源工具）；不做指纹归并、不算 runs、不做形状归一化——相似性只由 LLM 判断。流水按本地日分片，`shapeRetentionDays` 默认 **0 = 永不自动清理**；只有 AI/用户显式 `memory forget target=pwsh|scripts filter=…` 才会删行。`SHAPE_USAGE.json` 记每日用量（天数不自动裁剪）。提醒只看每日阈值 `pwshDailyRuns`(500) / `scriptsDailyRuns`(100)；`recall` 第一行报「今日已记录 N 次；原始样本共 M 条（最早某天），不自动清理」，并支持 `since=YYYY-MM-DD` / `until=…` 回看某天。
- **工具面用量**：`TOOL_USAGE.jsonl` 记录当前注册的每个工具（未调用也记 0 次）及成功/失败/中止次数；`recall target=tools` 可查。登记满 `toolUsageReviewDays`（默认 30 天）且总次数 ≤ `toolUsageLowCalls`（默认 0）的候选会触发一次事件提醒：先重读 `recall target=tools`，把工具名、次数、用途报给用户，并用 `ask_user` 请示是否移出工具面；未获同意不会改。历史调用不回填。
- **跨会话反馈**：`action=feedback` 面向任何 DSH 插件面的改进建议（不再只限 dsh-hone 自身）；报告写入 `FEEDBACK.jsonl` 并投给 `FEEDBACK_TARGET.txt` 指向的 memory 插件优化工具会话（插件管理与 GitHub 维护会话）。同一来源在 500ms 窗口内的多条反馈合成一条 digest，逐条保留 id 与正文，只 `prompt` 一次。
- **默认本地**：所有账本都是 `$DSH_HOME/hone` 下的本地文件；插件不自行联网。跨会话反馈也走本机 DSH 的 session controller。

配置项的默认值和范围在 `lib/config.js`；核心接线在 `lib/index.js`，`memory` 工具定义在 `lib/tool.js`。

## 测试

```sh
npm test
```

使用 Node 内置测试运行器（Node >= 22）。测试全部使用临时目录和 mock，不读写真实的 `$DSH_HOME/hone`。

## 与 DeepSeek Harness 的版本关系

面向 DSH 0.4 的 `tools` / `systemPrompt` / `agent.inject` 与 session controller 接口。DSH 升级若有结构变化，先跑测试再在当前 profile 做一次只读验证。

## 许可

本仓库以 **MITNC-1.0**（MIT + NO CLAUDE License）提供，全文见 [LICENSE](LICENSE)。这是 source-available 的自定义许可，不是 OSI 开源许可证。
