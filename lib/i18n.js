/**
 * dsh-hone — copy dictionary (zh authoritative, en follows).
 *
 * In this system the copy IS function: the tool description names the three
 * actions, parameters carry their own rules, and everything procedural that
 * only matters at one moment (induction, placement, coverage, key
 * confirmation) is delivered by the program in that moment rather than kept
 * as standing prompt text. This dictionary is the runtime source of truth
 * (zh authoritative, en follows); the workspace COPY.md is historical notes.
 *
 * @module dsh-hone/i18n
 */

/** @type {Record<string, [string, string]>} */
export const DICT = {
  // ── tool description ──
  'memory.desc': [
    '跨会话记忆与经验账本。',
    'Cross-session memory and lesson ledgers.',
  ],
  // Cross-tool rules live in the harness-owned system-prompt section (P.1);
  // the memory tool schema only owns how to use the memory tool itself.
  'protocol.text': [
    '## dsh-hone 整理协议\n提醒只说明条件刚触发，不是当前状态；先按提醒里的入口重读，当次读取才算数。\n- 超限整理：先只读核对；把一组的计划写进给用户看的回复正文（哪几条、每条原文全文、合并后全文、删哪些、依据），再用 ask_user 只问是否执行（question/header 只放短问题）；一次一组，等用户决定后再改。改记忆、工具或规则前也先 ask_user，等用户决定后再改。\n- 碎片：踩坑修好、假设或边界被证伪、同一做法复发、用户纠正判据或被拒后学会约束时，当场 remember target=fragments（background/conclusion/experience 三段）；流水账、偶发手滑不记。子 agent 不维护记忆，教训由主会话补记；收尾或压缩前若有过这类教训，先补记。\n- 取用：先看已注入快照摘要；缺全文只按 id recall（可 ids 多条）；禁止猜 filter/tag 探路，recall 必须带 target 或只给 id，空结果即停；浏览先 detail=index、limit≤10，干活不整池拉；同一参数同会话只取一次。写入只留「少了它会重付代价、代码/文档查不到」的短句（fragments ≤2 行三段；facts 一句话）。稳定规则落位 AGENTS.md/skill/脚本后立刻 forget 源；work/pwsh/scripts/failures 账本只在提醒触发时查，signals 仅整理复盘查。\n- 升格常驻提示词：只收稳定、高频、通用、违反代价高的硬判据；先确认目标 cwd 的注入链会加载该 AGENTS（全局 $DSH_HOME/AGENTS.md 或项目 AGENTS.md），写前 ask_user，写后新会话验证，再 forget 源；细则见 rule-optimization 技能。\n- 工具建成后立即审 PWSH/SCRIPTS 账本，用 memory forget target=pwsh|scripts filter=… 清掉已被工具覆盖的旧记录。\n- 反馈：任何 DSH 插件面改进建议（含 dsh-hone 自身及其它插件的工具、预设、提示词、统计、索引等）都用 memory action=feedback 上报现象、证据、方向，投给 memory 插件优化工具会话（插件管理与 GitHub 维护会话，见 FEEDBACK_TARGET.txt）；不要只记成普通碎片。',
    '## dsh-hone consolidation protocol\nA notice means a condition just triggered, not that it is still true: re-read through the entry point it names; only the fresh read counts.\n- Over-limit cleanup: verify read-only first; write the group plan in the reply the user reads (which entries, each full text, the full merged text, what to delete, why), then use ask_user only to ask whether to proceed (question/header: short question only); one group at a time, wait for the user\'s decision before changing anything. Ask the user before changing any other memory, tool, or rule as well.\n- Fragments: when a pitfall is fixed, an assumption/boundary is falsified, a practice recurs, your criterion is corrected, or you learn a constraint after rejection, call remember target=fragments on the spot (background/conclusion/experience); skip logs and one-off slips. Subagents do not maintain memory; the main session records their lessons. Before wrapping up or compaction, record any such lessons first.\n- Reading memory: read the injected snapshot summaries first; fetch full text only by id recall (ids for several); never probe with guessed filter/tag — recall needs target or only id, stop on an empty result; to browse use detail=index and limit≤10, never dump the pool while working; recall the same params once per session. Write only short lines you would pay for again and cannot find in code/docs (fragments: ≤2 lines × 3 fields; facts: one sentence). After a stable rule lands in AGENTS.md/skill/script, forget its source; query work/pwsh/scripts/failures ledgers only on a trigger notice, and signals only during review.\n- Promoting to standing prompts: only stable, frequent, general, high-cost hard criteria; first confirm the target cwd\'s injection chain loads that AGENTS (global $DSH_HOME/AGENTS.md or project AGENTS.md), ask_user before writing, verify in a new session, then forget the source; see the rule-optimization skill.\n- After building a tool, audit PWSH/SCRIPTS ledgers and clear old rows now covered by the tool with memory forget target=pwsh|scripts filter=….\n- Feedback: report any DSH plugin-surface improvement (including dsh-hone\'s own tools, presets, prompts, stats, indexes, and other plugins) with memory action=feedback: symptom, evidence, direction. It goes to the memory-plugin optimization-tool session (plugin management & GitHub maintenance; see FEEDBACK_TARGET.txt); do not just record it as an ordinary fragment.',
  ],

  // ── parameter descriptions ──
  'param.action': [
    'recall 读；remember 写（只记以后少它会重付代价、代码/文档查不到的经验，成功后才能说记下了）；forget 删（不可恢复）；work 提案；feedback 上报 DSH 插件面问题到 memory 插件优化工具会话（见 FEEDBACK_TARGET.txt）。',
    'recall reads; remember writes (only lessons that would cost you again and are not in code/docs; say it is recorded only after success); forget deletes (irreversible); work proposes; feedback reports DSH plugin-surface issues to the memory-plugin optimization-tool session (see FEEDBACK_TARGET.txt).',
  ],
  'param.target': [
    'memory 跨项目；user 用户；key 项目关键；session 本会话；facts 产品状态；fragments 候选经验；其余是程序账本。',
    'memory=cross-project; user=profile; key=project key; session=this session; facts=product state; fragments=candidate lessons; the rest are program ledgers.',
  ],
  'param.id': [
    '稳定轨 8 位 id；碎片 f-… id（#N 仅是位置）。',
    'recall full text / remember rewrite: 8-char id for stable tracks; f-… id for fragments (#N is positional only).',
  ],
  'param.state': [
    'work 必填；built 需 graduated_to。',
    'Required for work: proposed (with content) / accepted / built (with graduated_to) / rejected.',
  ],
  'param.ids': [
    '逗号分隔；recall 多条碎片全文，forget 删条目/碎片。',
    'Comma-separated: recall fetches fragment full texts; forget deletes entries/fragments.',
  ],
  'param.filter': [
    '筛选子串。',
    'Substring filter.',
  ],
  'param.detail': [
    'index 默认；full 取全文/原始记录。',
    'fragments: index (default) or full; ledgers: full shows raw content.',
  ],
  'param.since': [
    'YYYY-MM-DD；fragments / pwsh / scripts 可用。',
    'fragments / pwsh / scripts from date (YYYY-MM-DD, inclusive).',
  ],
  'param.until': [
    'YYYY-MM-DD；fragments / pwsh / scripts 可用。',
    'fragments / pwsh / scripts through date (YYYY-MM-DD, inclusive).',
  ],
  'param.limit': [
    '最多条数（轨 30 / 碎片 20 / 账本 20）。',
    'Max entries (tracks 30 / fragments 20 / ledgers 20).',
  ],
  'param.offset': [
    '跳过前 N 条。',
    'Skip first N.',
  ],
  'param.content': [
    'remember 或 feedback 的正文；remember 先总结提炼，feedback 写现象、证据、方向。',
    'Body for remember or feedback; summarize first for remember, and give symptom, evidence, direction for feedback.',
  ],
  'param.summary': [
    '长条目的检索摘要。',
    'Search summary for a long entry.',
  ],
  'param.kind': [
    '稳定轨可选：knowledge / experience / method。',
    'Optional for stable tracks: knowledge / experience / method.',
  ],
  'param.tag': [
    'facts 必填：主题名（同主题覆盖）。',
    'Required for facts: topic name (same topic overwrites).',
  ],
  'param.branches': [
    'key 分支范围。',
    'Branch scope for key.',
  ],
  'param.background': [
    '背景：当时在做什么、遇到什么问题/约束。',
    'Required for fragments: background — what you were doing and what problem/constraint you hit.',
  ],
  'param.conclusion': [
    '结论：根因与解决（改动/决策/验证）。',
    'Required for fragments: conclusion — root cause and fix (changes/decisions/verification).',
  ],
  'param.experience': [
    '经验：以后怎么判断/做及边界。',
    'Required for fragments: experience — how to judge/act next time and the boundary.',
  ],
  'param.graduatedTo': [
    'file:<路径>|skill:<名>|none:<说明>。',
    'file:<path>|skill:<name>|none:<reason>; required to forget a fragment.',
  ],

  // ── tracks / snapshot ──
  'track.key': ['本项目关键记忆', 'Project key memories'],
  'track.session': ['本会话记忆', 'Session memory'],
  'track.memory': ['长期记忆', 'Long-term memory'],
  'track.user': ['用户档案', 'User profile'],
  'track.facts': ['产品状态速查', 'Product state facts'],
  'track.fragments': ['碎片池', 'Fragment pool'],
  'track.pwsh': ['pwsh 命令账本', 'pwsh command ledger'],
  'track.scripts': ['脚本账本', 'script ledger'],
  'track.work': ['重复工作候选', 'Repeated-work candidates'],
  'track.failures': ['失败账本', 'failure ledger'],
  'track.tools': ['工具使用统计', 'tool usage'],
  'track.signals': ['高信号时刻账本', 'signal ledger'],

  'work.kind.pwsh': ['pwsh 命令', 'pwsh command'],
  'work.kind.script': ['脚本', 'script'],
  'work.kind.inline': ['inline python', 'inline python'],
  'work.state.open': ['待判断', 'open'],
  'work.state.proposed': ['已写提案，待用户决定', 'proposed; awaiting user'],
  'work.state.accepted': ['用户已同意，待实现', 'accepted; to build'],
  'work.state.built': ['已工具化', 'built'],
  'work.state.rejected': ['已驳回', 'rejected'],
  'work.state.reappeared': ['处置后同类又出现', 'reappeared after handling'],

  'snap.key.head': ['## 本项目关键记忆（避免走弯路的最关键 1–2 句）', '## Project key memories (the 1–2 most critical sentences that keep the next run from taking a wrong turn)'],
  'snap.key.summaryHead': [
    '## 本项目关键记忆（避免走弯路的最关键 1–2 句；摘要，全文用 memory recall id=<id>）',
    '## Project key memories (the 1–2 most critical sentences that keep the next run from taking a wrong turn; summary, full text via memory recall id=<id>)',
  ],
  'snap.key.branchHead': [
    '## 本项目关键记忆（避免走弯路的最关键 1–2 句；当前分支：{branch}，仅注入匹配分支的条目）',
    '## Project key memories (the 1–2 most critical sentences that keep the next run from taking a wrong turn; branch: {branch}; only matching entries injected)',
  ],
  'snap.key.branchSummaryHead': [
    '## 本项目关键记忆（避免走弯路的最关键 1–2 句；摘要，当前分支：{branch}；全文用 memory recall id=<id>）',
    '## Project key memories (the 1–2 most critical sentences that keep the next run from taking a wrong turn; summary, branch: {branch}; full text via memory recall id=<id>)',
  ],
  'snap.session.head': ['## 本会话记忆', '## Session memory'],
  'snap.session.summaryHead': [
    '## 本会话记忆（摘要；全文用 memory recall id=<id>）',
    '## Session memory (summary; full text via memory recall id=<id>)',
  ],
  'snap.memory.head': ['## 长期记忆（跨项目可复用；按适用条件取用）', '## Long-term memory (cross-project reusable; apply when its condition matches)'],
  'snap.memory.summaryHead': [
    '## 长期记忆（跨项目可复用；摘要，按适用条件取用；全文用 memory recall id=<id>）',
    '## Long-term memory (cross-project reusable; summary, apply when the condition matches; full text via memory recall id=<id>)',
  ],
  'snap.user.head': ['## 用户档案', '## User profile'],
  'snap.user.summaryHead': [
    '## 用户档案（摘要；全文用 memory recall id=<id>）',
    '## User profile (summary; full text via memory recall id=<id>)',
  ],
  'snap.snapshotTruncated': [
    '…（快照超过 {limit} 字符已截断；用 memory recall 查明细）',
    '… (snapshot exceeded its {limit}-character budget and was truncated; use memory recall for details)',
  ],

  // ── attention notice ──
  'attention.hintHead': ['[dsh-hone] 提示：', '[dsh-hone] Notice:'],
  'attention.triggerHead': ['[dsh-hone] 条件触发（事件提醒）：', '[dsh-hone] Condition triggered (event notice):'],
  'attention.summaryTriggered': ['dsh-hone 条件触发', 'dsh-hone condition triggered'],
  'attention.summaryHint': ['dsh-hone 提示', 'dsh-hone notice'],
  'attention.triggerFoot': [
    '这是触发事件，不是当前状态；按入口重读，若仍成立按 hone:protocol 处理。',
    'This is a trigger event, not current state; re-read through its entry point and, if it still holds, follow hone:protocol.',
  ],
  'attention.eventTrack': [
    '- {track}：触发容量条件（整理目标 {target} 条）。查当前：memory recall target={query}',
    '- {track}: capacity condition triggered (consolidation target: {target}). Check live: memory recall target={query}',
  ],
  'attention.eventFacts': [
    '- {track}：触发容量条件。查当前：memory recall target={query}',
    '- {track}: capacity condition triggered. Check live: memory recall target={query}',
  ],
  'attention.eventFragments': [
    '- 碎片池：触发阈值条件。查当前：memory recall target=fragments',
    '- Fragment pool: threshold condition triggered. Check live: memory recall target=fragments',
  ],
  'attention.eventPwsh': [
    '- 手写 pwsh 使用形状：今日调用量超过每日阈值。查当前：memory recall target=pwsh',
    '- Handwritten pwsh shapes: today’s volume crossed the daily threshold. Check live: memory recall target=pwsh',
  ],
  'attention.eventScripts': [
    '- 手写 py 使用形状（python 工具）：今日调用量超过每日阈值。查当前：memory recall target=scripts',
    '- Handwritten python shapes (python tool): today’s volume crossed the daily threshold. Check live: memory recall target=scripts',
  ],
  'attention.eventWork': [
    '- 重复工作 [{id}] {kind}「{title}」：触发候选条件。查当前：memory recall target=work filter={id}',
    '- Repeated work [{id}] {kind} “{title}”: candidate condition triggered. Check live: memory recall target=work filter={id}',
  ],
  'attention.eventWorkDigest': [
    '- 重复工作候选：触发候选条件。查当前：memory recall target=work',
    '- Repeated-work candidates triggered. Check live: memory recall target=work',
  ],
  'attention.eventFailures': [
    '- 失败账本：触发阈值条件。查当前：memory recall target=failures',
    '- Failure ledger: threshold condition triggered. Check live: memory recall target=failures',
  ],
  'attention.eventToolUsage': [
    '- 工具使用：有登记后很少使用的工具。查当前：memory recall target=tools；确认仍注册的候选后，把工具名、次数和用途报给用户，并用 ask_user 请示是否移出工具面。未获同意前不要改工具面。',
    '- Tool usage: some registered tools are rarely used. Check live: memory recall target=tools; confirm the candidates are still registered, report their names, counts and purpose, then use ask_user to ask whether to remove them from the tool surface. Do not change the surface without consent.',
  ],
  'attention.artifactsHead': ['可落位物件：', 'Landable artifacts:'],
  'attention.skills': ['技能 {n} 个：{names}', 'Skills ({n}): {names}'],
  'attention.skillsNone': ['技能：无', 'Skills: none'],
  'attention.plugins': ['插件 {n} 个：{names}', 'Plugins ({n}): {names}'],
  'attention.pluginsNone': ['插件：无', 'Plugins: none'],
  'attention.rules': ['规则：{paths}', 'Rules: {paths}'],
  'attention.rulesNone': ['规则：无', 'Rules: none'],
  'attention.artifactsMore': ['（完整清单：memory recall target=artifacts）', '(full list: memory recall target=artifacts)'],
  'attention.failuresHow': [
    '修好并验证后 memory forget target=failures filter=<工具名>；反复失败也可能是可记的坑（remember target=fragments）。看全部：memory recall target=failures。',
    'After fixing and verifying: memory forget target=failures filter=<tool>; repeated failures may also be a lesson (remember target=fragments). Full list: memory recall target=failures.',
  ],
  'attention.hintFixed': [
    '{tool} 同类失败短时重复又已成功——若可复现才记一条坑/做法（remember target=fragments）。单次手滑忽略。',
    '{tool} hit the same failure repeatedly, then succeeded — record only if reproducible (remember target=fragments); ignore one-off slips.',
  ],
  'attention.hintScriptRan': [
    '脚本 {name} 刚写完跑通——可复用就记一条碎片（remember target=fragments）；若是把记忆落位成脚本，forget 删源。',
    'Script {name} was written and then ran — if reusable, record a fragment (remember target=fragments); if it landed memory, forget the source.',
  ],
  'attention.hintSkillWritten': [
    '技能 {name} 刚写入——若是把记忆/碎片落位进技能，forget 删源；否则可记一条碎片（remember target=fragments）。',
    'Skill {name} was just written — if memory/fragments landed there, forget the sources; otherwise record a reusable fragment (remember target=fragments).',
  ],
  'hook.compactNudge': [
    '上下文刚压缩完成（{tokens} tokens → 摘要）。有可复用的坑/做法/判据就 remember target=fragments（background/conclusion/experience：背景/结论/经验）；产品状态更新 remember facts；纯流水账忽略。摘要摘录已进信号账本（memory recall target=signals）。',
    'Context was just compacted ({tokens} tokens → summary). Record reusable pitfalls/practices/criteria with remember target=fragments (background/conclusion/experience); product-state updates with remember facts; skip logs. A summary excerpt is in the signal ledger (memory recall target=signals).',
  ],
  'hook.interruptNudge': [
    '上一回合（turn {turn}）被用户中断了。如果是因为方向错了、做法不该那样或被喊停：先按 AGENTS 06 回查提示词机制，把判据记下来——可复用的坑/做法 remember target=fragments；对用户偏好 remember target=user；然后按用户最新的话继续，别自作主张重来。',
    'The previous turn (turn {turn}) was stopped by the user. If it was stopped because the direction or approach was wrong: first audit the prompt mechanism per AGENTS 06, then record the criterion — reusable pitfall/practice with remember target=fragments; user preference with remember target=user — and continue from the user’s latest words instead of restarting on your own.',
  ],
  'hook.scoldNudge': [
    '用户刚表达了否定/纠正（原话节选：{excerpt}）。若是在否定你的做法：先按 AGENTS 06 回查提示词机制。停一下：把被纠正的判据记下来——可复用的坑/做法 → remember target=fragments（三段：background/conclusion/experience）；对用户或工作方式的偏好 → remember target=user（或 memory）；只记短的、下次还会用到的，然后先按用户说的改。',
    'The user just rejected or corrected something (excerpt: {excerpt}). If the user is rejecting your approach: first audit the prompt mechanism per AGENTS 06. Pause: record the corrected criterion — reusable pitfall/practice → remember target=fragments (background/conclusion/experience); preference about the user or way of working → remember target=user (or memory); keep it short and only if it will matter again, then do what the user said first.',
  ],
  'hook.praiseNudge': [
    '用户刚认可了这个做法（原话节选：{excerpt}）。如果这是可复用的方法或判据，remember target=fragments（三段：background/conclusion/experience）；一次性客套忽略。',
    'The user just approved this approach (excerpt: {excerpt}). If it is a reusable method or criterion, remember target=fragments (background/conclusion/experience); ignore one-off politeness.',
  ],

  // ── on-demand methods ──
  'method.coverage': [
    '覆盖度判法：把重复条目读成同一件工作，先对照已有工具/技能/规则，分清是工具功能缺口/错误，还是引导面不足（入口、描述、示例或规则没让人用对）；引导不足先改现有描述/提示词/技能，功能缺口优先改造已有工具，确无载体才考虑新建，整体优先删并、尽量少加。能且会反复→写具体提案（重复几次、对照过哪些已有工具/规则、为什么改现有不够、替代哪几步；固定验证通常只需一个必填小参数），action=work state=proposed content=… 后用 ask_user 让用户拍板；同意→state=accepted；做出来并验证→state=built graduated_to=…；已有工具/技能覆盖→改用并 state=rejected；一次性/误报才 state=rejected。rejected 只是本次决定，不是屏蔽重复的白名单。',
    'Coverage review: read repeated entries as one kind of work, compare against existing tools/skills/rules, and decide whether it is a missing/broken tool capability or a guidance gap (entry point, description, example, or rule not leading the model correctly). Fix guidance first in existing descriptions/prompts/skills; for capability gaps prefer modifying an existing tool; create a new one only when no carrier exists; prefer deleting/merging over adding. Recurring and feasible → write a concrete proposal (repeat count, which existing tools/rules were compared, why changing them is insufficient, which steps it replaces; fixed checks usually need one required small argument), record action=work state=proposed content=… then ask_user; approved → state=accepted; built and verified → state=built graduated_to=…; covered by an existing tool/skill → switch to it and state=rejected; only one-offs/false positives → state=rejected. Rejected records this decision, not an allowlist that silences repeated work.',
  ],
  'method.fragments': [
    '归纳五步：扫池找同类→排条件→找共同条件（问原因同不同，不问像不像；找不到就退回）→合成一句能解释全部的话→拿一个没列进来的场景检验（管不住就退回/保留）。两条先合并、三条才归纳；宁可误合并不可漏。归属先看 cwd：默认归来源项目局部；只有别的 cwd 实际也在用才升全局（库/技术通用不算）；局部 key 只在对应 cwd 的会话写。落位看内容性质：文档/规则、工具/脚本、技能（每次都要在眼前的习惯才留 memory）。提炼时同时对照已有工具/技能/规则：先判断这些经验指向工具功能缺口/错误，还是引导面不足（入口、描述、示例、规则没让人用对）；引导不足先改现有描述/提示词/技能，功能缺口优先改造已有工具，确无载体才考虑新建；整体优先删并、尽量少加。落位前先把原文全文与合并后全文写在给用户看的回复正文里，再说清哪几条、共同条件、判据、落到哪、删哪些，然后用 ask_user 只问确认。落位后 forget target=fragments ids=… graduated_to=…。',
    'Five steps: sweep the pool for like causes; list conditions; find the common condition (ask whether the cause is the same, not whether they look alike; bail if none); synthesize one line that explains them all; test on a scenario not in the list (rewrite or keep if it fails). Merge at two, induct at three; rather over-merge than miss. Ownership first by cwd: a fragment with a cwd is local to its source project; promote to global only when other cwds actually use it (a generic library/technique alone is not evidence); write project-local keys only in a session for that cwd. Place by content: doc/rule, tool/script, or skill (only always-on habits stay in memory). While consolidating, compare against existing tools/skills/rules: decide whether these lessons point to a missing/broken tool capability or a guidance gap (entry point, description, example, or rule not leading the model correctly); fix guidance first in existing descriptions/prompts/skills, for capability gaps prefer modifying an existing tool, and create a new one only when no carrier exists; prefer deleting/merging over adding. Before placing, write the full source text and full merged text in the reply the user reads, then state which fragments, the common condition, the rule, where it lands, and which get deleted, and use ask_user only for confirmation. Then forget target=fragments ids=… graduated_to=….',
  ],
  'method.skillRefs': [
    '造工具或决定落位时按需用 skill 工具加载：`rule-optimization`（先定形态与落点）、`optimize`（工具设计、命名、接口自明与调优）、`dsh-system-optimization`（DSH 插件/preset/bundle）。',
    'When building a tool or deciding where a lesson lands, load the matching skill with the skill tool as needed: `rule-optimization` (shape and placement), `optimize` (tool design, naming, self-evident interfaces, and tuning), `dsh-system-optimization` (DSH plugin/preset/bundle).',
  ],
  'method.tools': [
    '工具使用统计：所有当前注册工具都在账本（未调用记 ×0），每次工具结果累计一次，按总次数降序。成功=无错误且无软失败，失败=协议错误或非零退出等，中止单独计；可用 filter 按工具名筛选、limit/offset 翻页。只按需查询，不进快照。',
    'Tool usage: every currently registered tool is in the ledger (never called = ×0), one count per tool result, sorted by total calls. success=no error or soft failure; failed=protocol error or non-zero exit; aborted is separate. Filter by tool name with filter; page with limit/offset. Query-only, never injected.',
  ],
  'method.toolsReview': [
    '低使用候选＝登记≥{days}天且总次数≤{calls}。确认仍注册后，把工具名、次数、用途逐项报给用户，并用 ask_user 请示是否移出工具面；未获同意不要禁用或移除。',
    'Low-use candidates = registered for at least {days} day(s) and called at most {calls} time(s). Confirm they are still registered, report each name, count and purpose, then use ask_user to ask whether to remove it from the tool surface; do not disable or remove without consent.',
  ],

  'method.fragmentWrite': [
    '记碎片写法（remember target=fragments，三段都必填，不要用 content/summary）：background=背景（当时在做什么、遇到什么现象/问题/约束）；conclusion=结论（根因是什么、问题是怎么解决的：改动/决策/验证）；experience=经验（以后同类情况怎么判断、怎么做、边界）。示例：background="给 MFC 控件加 WS_EX_TRANSPARENT 后按钮点击无反应，兄弟下拉框正常"；conclusion="扩展样式让鼠标点击穿透到下层窗口；去掉样式并复核资源后恢复点击"；experience="控件点不动先查 .rc 扩展样式，再查层级与门控"。已有同一件事的条目就带 id 改写，不要重复追加。',
    'How to write a fragment (remember target=fragments; all three parts required, do not use content/summary): background=what you were doing and what problem/constraint you hit; conclusion=the root cause and how it was solved (changes/decisions/verification); experience=how to judge and what to do next time, plus its boundary. Example: background="after adding WS_EX_TRANSPARENT to an MFC control the button stopped responding while sibling combos worked"; conclusion="the extended style let mouse clicks pass through to the window below; removing it and reloading the dialog restored clicks"; experience="when one MFC child ignores clicks while siblings work, check .rc extended styles before layering or gating". If an entry for the same matter already exists, rewrite it by id instead of appending again.',
  ],

  'method.signals': [
    '高信号时刻账本（程序自动记，最新在前）：compact=上下文压缩（附摘要摘录）；compact-extract=每次自动提炼的结果（detail=状态 written/none/skipped/unparsed/error，excerpt=模型原始返回，返回 None 也保留；none/unparsed/error 不写记忆）；interrupted=回合被用户中断；praised=用户认可；scolded=用户否定/纠正。只在整理/复盘时查；用 filter 按 kind 筛（如 filter=compact-extract 或 filter=scolded）。它只是线索，不是结论：值得留的另走 remember fragments/key/user。',
    'Signal ledger (program-collected, newest first): compact=context compaction (with summary excerpt); compact-extract=one automatic extraction attempt (detail=status written/none/skipped/unparsed/error, excerpt=raw model reply, including a literal None that was discarded; none/unparsed/error write no memory); interrupted=turn stopped by the user; praised=user approval; scolded=user rejection/correction. Read it only when consolidating or reviewing; filter by kind (e.g. filter=compact-extract or filter=scolded). Clues, not conclusions: record what matters with remember fragments/key/user.',
  ],

  'method.pwshRaw': [
    'pwsh 原始命令流水（最新在前，每条一次调用）。这里只列样本，不做相似性归类——这一步是 LLM 的语义活：通读原始样本并归类，逐类对照已有工具/技能/规则：先分清是工具功能缺口/错误，还是引导面不足（入口、描述、示例、规则没让人用对）；引导不足先改现有描述/提示词/技能，功能缺口优先改造已有工具，确无载体才考虑新建；整体优先删并、尽量少加。需要立项时 action=work state=proposed content=… 并 ask_user；一次性探索忽略即可。流水按天分片、不自动清理（只有 memory forget 才删）：过了今天也能用 since=YYYY-MM-DD / until=… 回看某天的原始样本。要通读全部命令原文可用 recall target=pwsh detail=full limit=<总数>；新记录保留完整命令（最多 200000 字），旧截短行无法还原。',
    'Raw pwsh command journal (newest first, one row per call). It only lists samples; semantic grouping is the LLM’s job: read the raw samples in full and group them by work; compare each group against existing tools/skills/rules and decide whether it is a missing/broken tool capability or a guidance gap (entry point, description, example, or rule not leading the model correctly). Fix guidance first in existing descriptions/prompts/skills; for capability gaps prefer modifying an existing tool; create a new one only when no carrier exists; prefer deleting/merging over adding. To propose work: action=work state=proposed content=… then ask_user; ignore one-off exploration. Shards are per local day and never auto-pruned (only memory forget removes rows): after the day ends you can still read it with since=YYYY-MM-DD / until=…. To read all command text use recall target=pwsh detail=full limit=<total>; new rows keep the complete command (max 200000 chars), old truncated rows cannot be restored.',
  ],
  'method.scriptsRaw': [
    '手写 py 原始流水（python 工具、python -c、.py 脚本，最新在前，每次执行一条）。程序只记账不做归类——这一步是 LLM 的语义活：通读原始样本并归类，逐类对照已有工具/技能/规则：先分清是工具功能缺口/错误，还是引导面不足（入口、描述、示例、规则没让人用对）；引导不足先改现有描述/提示词/技能，功能缺口优先改造已有工具，确无载体才考虑新建；整体优先删并、尽量少加。需要立项时 action=work state=proposed content=… 并 ask_user；一次性分析忽略即可。流水按天分片、不自动清理（只有 memory forget 才删）：过了今天也能用 since=YYYY-MM-DD / until=… 回看某天的原始样本。要通读全部手写代码用 recall target=scripts detail=full limit=<总数>（read-all-script）；新记录保留完整原文（最多 200000 字），旧截短行无法还原。',
    'Raw handwritten python journal (python tool, python -c, .py scripts, newest first, one row per run). The program only records; grouping is yours: read the raw samples in full and group them by work; compare each group against existing tools/skills/rules and decide whether it is a missing/broken tool capability or a guidance gap (entry point, description, example, or rule not leading the model correctly). Fix guidance first in existing descriptions/prompts/skills; for capability gaps prefer modifying an existing tool; create a new one only when no carrier exists; prefer deleting/merging over adding. To propose work: action=work state=proposed content=… then ask_user; ignore one-off analysis. Shards are per local day and never auto-pruned (only memory forget removes rows): after the day ends you can still read it with since=YYYY-MM-DD / until=…. To read all handwritten code in one huge return use recall target=scripts detail=full limit=<total> (read-all-script); new rows keep complete text (max 200000 chars), old truncated rows cannot be restored.',
  ],
  'method.workDecisions': [
    'work 是 LLM 自己写下的重复工作判断（action=work）：先 state=proposed + content（写清是哪一类工作、对照过哪些已有工具/技能/规则、是工具功能缺口/错误还是引导面不足、为什么改现有工具或提示词不够、准备改造哪个工具或新建什么、替代哪几步；优先删并、尽量少加）→ ask_user → accepted → built（graduated_to）或 rejected。程序不生成候选，也不按相似性计数。',
    'work holds the LLM-authored repeated-work decisions (action=work): first state=proposed + content (what kind of work, which existing tools/skills/rules were compared, whether it is a missing/broken tool capability or a guidance gap, why editing an existing tool/prompt is insufficient, which existing tool to modify or what new tool is needed, and which steps it replaces; prefer deleting/merging over adding) → ask_user → accepted → built (graduated_to) or rejected. The program generates no candidates and counts no similarity.',
  ],

  // ── tool messages ──
  'msg.unknownAction': ['未知 action：{action}（recall/remember/forget/work/feedback）', 'Unknown action: {action} (recall/remember/forget/work/feedback)'],
  'msg.operationFailed': ['操作失败：{error}', 'Operation failed: {error}'],
  'msg.feedbackEmpty': ['feedback 需要 content（写现象、证据和改进方向）', 'feedback needs content (symptom, evidence, and improvement direction)'],
  'msg.feedbackNoSession': ['feedback 需要会话 id，当前拿不到', 'feedback needs a session id; none available'],
  'msg.feedbackNoTarget': ['feedback 未配置 memory 插件优化工具会话（缺少 FEEDBACK_TARGET.txt）', 'feedback has no memory-plugin optimization-tool session configured (FEEDBACK_TARGET.txt is missing)'],
  'msg.feedbackSelf': ['当前会话就是 memory 插件优化工具会话（由 FEEDBACK_TARGET.txt 指定），不向自己转发反馈', 'this is the memory-plugin optimization-tool session (configured by FEEDBACK_TARGET.txt); feedback is not forwarded to itself'],
  'msg.feedbackUnavailable': ['feedback 的跨会话通道不可用（sessionController 缺失）', 'the cross-session feedback channel is unavailable (sessionController is missing)'],
  'msg.feedbackSent': ['反馈已投给 memory 插件优化工具会话（编号 {id}）', 'feedback sent to the memory-plugin optimization-tool session (id {id})'],
  'msg.feedbackDeliveryFailed': ['反馈已记录（编号 {id}），但投递失败：{error}', 'feedback was recorded (id {id}) but delivery failed: {error}'],
  'msg.missingTarget': ['需要 target（recall 可只给 id）', 'target is required (recall may pass only id)'],
  'msg.recallTargetInvalid': ['recall 不支持 target={target}（可用 memory/user/key/facts/fragments/failures/scripts/pwsh/artifacts/work/tools）', 'recall does not support target={target} (use memory/user/key/facts/fragments/failures/scripts/pwsh/artifacts/work/tools)'],
  'msg.rememberTargetInvalid': ['remember 不支持 target={target}（可用 memory/user/key/session/facts/fragments）', 'remember does not support target={target} (use memory/user/key/session/facts/fragments)'],
  'msg.forgetTargetInvalid': ['forget 不支持 target={target}（可用 memory/user/key/facts/fragments/failures/scripts/pwsh）', 'forget does not support target={target} (use memory/user/key/facts/fragments/failures/scripts/pwsh)'],
  'msg.keyNeedsCwd': ['key/facts 轨需要会话工作目录，当前没有 cwd', 'key/facts tracks need a session working directory; no cwd found'],
  'msg.sessionNeedsId': ['session 轨需要会话 id，当前拿不到', 'session track needs a session id; none available'],
  'msg.emptyContent': ['content 不能为空', 'content must not be empty'],
  'msg.emptyIds': ['需要 ids（条目 id 或碎片 id，逗号分隔）', 'ids required (entry ids or fragment ids, comma-separated)'],
  'msg.badIds': ['ids 格式不对：{ids}', 'Invalid ids: {ids}'],
  'msg.emptyFilter': ['需要 filter（要清的形状/路径/工具名子串）', 'filter required (shape/path/tool substring to clear)'],
  'msg.summaryRequired': ['长条目（>2 行）必须给 summary', 'Long entries (>2 lines) require summary'],
  'msg.kindInvalid': ['kind 必须是 decision/knowledge/experience', 'kind must be decision/knowledge/experience'],
  'msg.fragmentMissing': ['碎片需要 background、conclusion、experience（背景/结论/经验）', 'Fragments require background, conclusion, experience'],
  'msg.fragmentKindInvalid': ['碎片不再使用 kind', 'Fragments no longer use kind'],
  'msg.fragmentAdded': ['已记碎片（池内共 {count} 条）。', 'Fragment recorded ({count} in the pool).'],
  'msg.fragmentRewritten': ['已改写碎片 #{index}（未新增）', 'Fragment #{index} rewritten (no new entry)'],
  'msg.fragmentRewrittenStable': ['已改写碎片 [{id}]（原地，未新增）', 'Fragment [{id}] rewritten (no new entry)'],
  'msg.fragmentBadId': ['碎片 id 格式不对：{id}（用 recall 的 f-… id 或 #N）', 'Invalid fragment id: {id} (use the f-… id from recall, or #N)'],
  'msg.fragmentIdNotFound': ['没有第 #{index} 条碎片（#N 是位置，会移位；建议用 recall 的 f-… id）', 'No fragment #{index} (#N is positional and shifts; prefer the f-… id from recall)'],
  'msg.fragmentStableNotFound': ['没有找到碎片 [{id}]（请重新 recall）', 'No fragment with id [{id}] (recall again)'],
  'msg.fragmentDetailInvalid': ['detail 只能是 index 或 full。', 'detail must be index or full.'],
  'msg.fragmentIndexHint': ['索引模式：全文用 ids=<f-…,…> 或 detail=full；可按 since/until/filter 筛。', 'Index mode: get full text with ids=<f-…,…> or detail=full; filter by since/until/filter.'],
  'msg.rememberAdded': ['已记入 {track}', 'Saved to {track}'],
  'msg.rememberReplaced': ['已改写 {track} [{id}]', 'Updated {track} [{id}]'],
  'msg.factsAdded': ['facts 已记入（tag={tag}，共 {count} 条）', 'facts saved (tag={tag}; {count} total)'],
  'msg.factsUpserted': ['facts 已更新（tag={tag}，共 {count} 条）', 'facts updated (tag={tag}; {count} total)'],
  'msg.factsNeedsTag': ['facts 需要 tag（主题）', 'facts require tag (topic)'],
  'msg.idNotFound': ['没有找到条目：{id}（{target}）', 'Entry not found: {id} ({target})'],
  'msg.missingIds': ['这些 id 不存在，未删除：{ids}', 'These ids do not exist; nothing deleted: {ids}'],
  'msg.forgetDone': ['已删除 {target} 的 {count} 条', 'Deleted {count} from {target}'],
  'msg.forgetFragmentsDone': ['已删除 {count} 条碎片', 'Deleted {count} fragments'],
  'msg.forgetGraduatedRequired': ['删碎片必须给 graduated_to（落位/并进已有条目的落点）', 'Fragments require graduated_to (placement or merge target)'],
  'msg.forgetNoMatch': ['没有匹配项（filter={filter}）', 'No matches (filter={filter})'],
  'msg.pwshForgotten': ['已清 pwsh 账本匹配“{filter}”的 {removed} 条，剩 {remaining} 条', 'Cleared {removed} pwsh ledger entries matching “{filter}”; {remaining} left'],
  'msg.scriptsForgotten': ['已清脚本账本匹配“{filter}”的 {removed} 条，剩 {remaining} 条', 'Cleared {removed} script ledger entries matching “{filter}”; {remaining} left'],
  'msg.failuresForgotten': ['已清失败账本工具“{filter}”的 {removed} 条', 'Cleared {removed} failure records for tool “{filter}”'],
  'msg.workMissing': ['没有找到这条 work 记录：{id}（memory recall target=work 看已有 id）', 'No work record with id={id} (use memory recall target=work to see existing ids)'],
  'msg.workStateNeedsId': ['accepted / built / rejected 需要 id（先 state=proposed 建条目，或用 recall target=work 看 id）', 'accepted / built / rejected need an id (create one with state=proposed first, or recall target=work for ids)'],
  'msg.workStateInvalid': ['work 的 state 必须是 proposed/accepted/built/rejected', 'work state must be proposed/accepted/built/rejected'],
  'msg.workProposalRequired': ['state=proposed 需要 content：写清这类工作、可做什么工具、替代哪几步', 'state=proposed needs content: the work, the tool it suggests, and the steps it replaces'],
  'msg.workProposed': ['已记下 [{id}] 的提案；现在用 ask_user 让用户拍板，同意后 action=work state=accepted。', 'Recorded proposal for [{id}]; use ask_user now, then action=work state=accepted if the user approves.'],
  'msg.workAccepted': ['[{id}] 已标为用户同意待实现；做出来验证后用 action=work state=built graduated_to=file:<路径>|skill:<名>。', '[{id}] marked accepted; after building and verifying use action=work state=built graduated_to=file:<path>|skill:<name> to retire the old evidence.'],
  'msg.workBuilt': ['[{id}] 已标为已工具化（{artifact}）。', '[{id}] marked built ({artifact}).'],
  'msg.workRejected': ['[{id}] 已驳回：这条判断已记下，以后同样的事按已驳回处理。', '[{id}] marked rejected: decision recorded; treat the same kind of work as rejected from now on.'],
  'msg.workBuiltNeedsPlacement': ['state=built 需要 graduated_to=file:<路径> 或 skill:<名称>，且文件/技能已存在。', 'state=built needs graduated_to=file:<path> or skill:<name>, with the file/skill already present.'],
  'msg.workUpdateFailed': ['work 候选状态写入失败：{error}', 'Failed to update the work candidate: {error}'],
  'msg.graduationFormat': ['graduated_to 格式：file:<绝对路径> ｜ skill:<技能名> ｜ none:<说明>', 'graduated_to format: file:<absolute path> | skill:<name> | none:<reason>'],
  'msg.graduationMissing': ['graduated_to 缺目标', 'graduated_to has no target'],
  'msg.graduationFileMissing': ['落位文件不存在：{path}（先把东西做出来再删源）', 'Placement file does not exist: {path} (build it before removing the source)'],
  'msg.graduationSkillMissing': ['技能不存在：{path}（先把 SKILL.md 写出来再删源）', 'Skill does not exist: {path} (write SKILL.md before removing the source)'],
  'msg.graduationKind': ['不认识的落位类型：{kind}（只支持 file/skill/none）', 'Unknown placement kind: {kind} (only file/skill/none)'],
  'msg.pwshUsage': ['今日 pwsh：{today} 次；流水 {ledger} 条（最早 {oldest}）', 'pwsh today: {today}; journal {ledger} rows (oldest {oldest})'],
  'msg.scriptsUsage': ['今日手写 py：{today} 次；流水 {ledger} 条（最早 {oldest}）', 'Handwritten python today: {today}; journal {ledger} rows (oldest {oldest})'],
  'msg.recallNoTarget': ['recall 需要 target（memory/user/key/session/facts/fragments/failures/scripts/pwsh/artifacts/work/tools），或只给 id 取单条全文；只给 filter/tag 不行。', 'recall needs target (memory/user/key/session/facts/fragments/failures/scripts/pwsh/artifacts/work/tools), or only id for one full entry; filter/tag alone is not valid.'],
  'msg.recallEmptyHint': ['没有匹配。', 'No matches.'],
  'msg.lowUseLine': ['低使用候选：{items}', 'Low-use candidates: {items}'],
  'msg.recallNotFound': ['没有找到 id={id} 的条目', 'No entry with id={id}'],
  'msg.recallIdTargetInvalid': ['id 取全文只支持 memory/user/key/session/facts', 'id lookup supports only memory/user/key/session/facts'],
  'msg.recallCount': ['{track}：{shown} 条', '{track}: {shown} entries'],
  'msg.recallCountPaged': ['{track}：显示 {shown}/{total} 条', '{track}: showing {shown}/{total} entries'],
  'msg.recallArtifacts': ['可落位物件（完整清单）', 'Landable artifacts (full list)'],
  'msg.keyConfirmHeader': ['关键记忆', 'Key memory'],
  'msg.keyConfirmQuestion': ['写入本项目关键记忆？只留避免之后走弯路的最关键 1–2 句，不是工作记录；要改内容可手写回答，会回给模型。', 'Write to project key memory? Only the 1–2 most critical sentences that keep later runs from taking a wrong turn—not a work log. To change it, type your answer; the model will see it.'],
  'msg.keyConfirmReplaceQuestion': ['改写这条本项目关键记忆？', 'Rewrite this project key memory?'],
  'msg.keyConfirmApprove': ['采纳', 'Approve'],
  'msg.keyConfirmReject': ['拒绝', 'Reject'],
  'msg.keyConfirmApproveDesc': ['写入 KEY.md，之后的会话都会看到', 'Write to KEY.md; later sessions will see it'],
  'msg.keyConfirmRejectDesc': ['不写入', 'Do not write'],
  'msg.keyConfirmed': ['已确认并写入本项目关键记忆', 'Confirmed and saved to project key memory'],
  'msg.keyConfirmFeedbackSummary': ['关键记忆未写入：你的手写回答已回给模型', 'Key memory not written: your typed answer went back to the model'],
  'msg.keyConfirmFeedbackHeader': ['关键记忆确认：你在确认时手写了回答，下面 {count} 条本次没有写入。请按你的回答修改后，重新用 memory remember target=key 提交并等待确认。', 'Key-memory confirmation: you typed an answer, so the {count} proposal(s) below were not written. Revise them from your answer, then submit again with memory remember target=key and wait for confirmation.'],
  'msg.keyConfirmFeedbackItem': ['你的回答：{custom}\n\n原提议：{content}', 'Your answer: {custom}\n\nOriginal proposal: {content}'],
  'msg.keyDeclined': ['用户未采纳，未写入', 'User declined; nothing written'],
  'msg.keyDeclinedCustom': ['用户未采纳，未写入（用户说：{custom}）', 'User declined; nothing written (user said: {custom})'],
  'msg.keySubagent': ['子代理不能直接让用户确认关键记忆；把这条写进最终结果交给主会话，或先记录为普通轨/碎片', 'A subagent cannot ask the user to confirm key memory; include it in the final result for the root session, or record it as a normal track/fragment'],
  'msg.keyAskUnavailable': ['当前环境没有用户确认通道，未写入 key 轨', 'No user-question channel is available; key track not written'],
  'msg.keyAskFailed': ['用户确认失败，未写入：{error}', 'User confirmation failed; nothing written: {error}'],
  'msg.keyQueued': ['关键记忆已排队，本轮结束后会弹窗请你确认（尚未写入）', 'Key memory queued; you will be asked to confirm after this turn ends (not written yet)'],
}

/** Active locale: 'en' when the environment asks for English, else 'zh'. */
export function getLocale() {
  const raw = String(process.env.LC_ALL ?? process.env.LANG ?? '').toLowerCase()
  return raw.startsWith('en') ? 'en' : 'zh'
}

/**
 * Translate one key with `{name}` interpolation.
 * @param {string} key - dictionary key.
 * @param {Record<string, string|number>} [params]
 * @param {'zh'|'en'} [locale]
 * @returns {string}
 */
export function t(key, params = {}, locale = getLocale()) {
  const pair = DICT[key]
  if (!pair) return key
  const text = locale === 'en' ? pair[1] : pair[0]
  return text.replace(/\{(\w+)\}/g, (_, name) => (params[name] !== undefined ? String(params[name]) : `{${name}}`))
}
