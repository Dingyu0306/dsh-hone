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
    'dsh-hone 记忆。recall 读 / remember 写 / forget 删 / work 提案 / feedback 反馈。何时记：踩坑后修好、参数或边界被证伪、同一做法重复出现、用户纠正了你的判据——只要以后少了它会重付代价、代码和文档里查不到，就当场 remember target=fragments（phenomenon+condition+tag+kind 四件套，写法见 recall target=fragments 的返回）。流水账、偶发手滑不记。facts=产品状态速查；key=项目关键记忆（弹窗确认后才写入）；memory/user/session=长期条目。用法：先看已注入的快照摘要；取全文只按 id（recall target=<轨> id=<8位id>）；别用猜的 filter/tag 试探、别整池拉（详见系统提示的记忆使用规约）。',
    'dsh-hone memory. recall reads / remember writes / forget deletes / work proposes / feedback reports. When to record: you hit a pitfall and fixed it, an assumption or boundary got falsified, the same practice recurred, or the user corrected your criterion — if losing it means paying again and code/docs cannot tell you, call remember target=fragments on the spot (phenomenon+condition+tag+kind; see the recall target=fragments output for the format). Skip logs and one-off slips. facts=product-state lookup; key=project key memory (written after the user confirms); memory/user/session=long-lived tracks. Usage: read the injected snapshot summaries first; fetch full text only by id (recall target=<track> id=<id>); never probe with guessed filter/tag or dump the whole pool (see the memory usage protocol in the system prompt).',
  ],
  // Cross-tool rules live in the harness-owned system-prompt section (P.1);
  // the memory tool schema only owns how to use the memory tool itself.
  'protocol.text': [
    '## dsh-hone 整理协议\ndsh-hone 的提醒只说明条件刚触发，不是当前状态；先按提醒中的入口重读，只有当次读取算数。确认超限时：先只读核对；**先把一组的计划写进给用户看的回复正文**（哪几条、每条原文全文、合并后的完整文本、删哪些、依据），再用 ask_user 只问是否按此执行；ask_user 的 question/header 只放短问题，原文清单不要只塞在那里。一次只做一组，等用户决定后再改；不要只报数字。改记忆、工具或规则前也先 ask_user，等用户决定后再改。\n- 记碎片（fragments）的时机：踩坑→修好、假设或边界被证伪、同一做法重复出现、用户纠正了你的判据、被拒后学会的约束——当场 remember target=fragments（phenomenon+condition+tag+kind），别等收尾；流水账/偶发手滑不记。子 agent 不做记忆维护，它带回的这类经验由主会话补记；一轮活干完或上下文快被压缩前，若有过这类教训，先补记再收尾。\n- 记忆使用规约（每条都算 token，按此顺序用）：① 先看已注入的快照摘要（key/memory/user 随上下文免费在），摘要够用就别 recall；② 缺全文只取确定的那一条：memory recall target=<轨> id=<8位id>（可 ids=逗号多条）；③ 禁止探路式 recall：不要拿猜的 filter/tag 去试探，recall 必须带 target（或只给 id）；空结果就停，不要再换词猜；④ 想浏览先看索引（detail=index），limit≤10，干活时别整池拉 20–50 条；⑤ 同一会话同一参数只 recall 一次，已读内容不重复取（除非被压缩掉）；⑥ 写入只记「少了它下次要重付代价、代码/文档里查不到」的短句（fragments ≤2 行四件套；facts 一句话），流水账不记；⑦ 稳定规则落位到 AGENTS.md / skill / 脚本后立刻 forget 源，别让快照和记忆池继续膨胀；work/pwsh/scripts/failures 账本只在提醒触发时查，平时不主动 recall；signals 账本同理（程序自动记的 compact/interrupted/praised/scolded 时刻），只在整理复盘时查。\n- 升格常驻提示词：只收稳定、高频、通用、违反代价高的硬判据；先确认目标 cwd 的注入链会加载该 AGENTS（全局 $DSH_HOME/AGENTS.md 或项目 AGENTS.md），写前 ask_user，写后新会话验证，再 forget 源；细则见 rule-optimization 技能。\n- 认为 dsh-hone 自身（协议、提示词、触发、工具接口、数据设计）不合理：用 `memory action=feedback` 上报现象、证据与改进方向，插件会投给维护会话；不要把它记成普通碎片。',
    '## dsh-hone consolidation protocol\nA dsh-hone notice means a condition just triggered, not that it is still true: re-read through the entry point it names; only the fresh read counts. Once an over-limit memory track or fragment pool is confirmed: verify read-only first; **write the group plan in the reply the user reads** (which entries, each entry’s full text, the full merged text, what to delete, and why), then use ask_user only to ask whether to proceed; put only the short question in ask_user’s question/header — do not put the source text only there. One group at a time, and wait for the user’s decision before changing anything; do not only report counts. Ask the user and wait for the decision before changing any other memory, tool, or rule as well.\n- When to record a fragment: pitfall → fixed, assumption or boundary falsified, the same practice recurring, your criterion corrected by the user, a constraint learned after a rejection — call remember target=fragments on the spot (phenomenon+condition+tag+kind); do not wait for wrap-up; skip logs and one-off slips. Subagents do not maintain memory: lessons they bring back are recorded by the main session. Before wrapping up a heavy turn or when context is about to be compacted, record such lessons first.\n- Memory usage protocol (every item costs tokens; follow this order): (1) read the injected snapshot summaries first (key/memory/user are free in context); if a summary suffices, do not recall; (2) when full text is needed, fetch only the known entry: memory recall target=<track> id=<8-char id> (or ids=comma,separated); (3) no probing recalls: never try guessed filter/tag values — recall must carry target (or only id); on an empty result stop instead of guessing more words; (4) to browse, read the index first (detail=index) with limit<=10; never pull 20–50 rows while working; (5) recall the same params once per session and do not re-fetch what you already read (unless compacted away); (6) write only short lines that would make you repay the cost and are not in code or docs (fragments <= 2 lines with the four fields; facts one sentence); skip logs; (7) once a stable rule lands in AGENTS.md / a skill / a script, forget the source so the snapshot and pool stop growing; query the work/pwsh/scripts/failures ledgers only when a notice fires, not routinely; the same goes for the signals ledger (program-collected compact/interrupted/praised/scolded moments), read it only while consolidating.\n- Standing-prompt promotion: only a stable, high-frequency, broadly applicable hard rule whose violation is high-cost qualifies. First confirm the target cwd’s injection chain loads that AGENTS.md (global $DSH_HOME/AGENTS.md or a project AGENTS.md); ask_user before writing, verify in a new session, then forget the source. See the rule-optimization skill for details.\n- When dsh-hone itself looks unreasonable (protocol, prompts, triggers, tool interface, data design), use `memory action=feedback` to report the symptom, evidence, and improvement direction; the plugin forwards it to the maintenance session. Do not record it as an ordinary fragment.',
  ],

  // ── parameter descriptions ──
  'param.action': [
    'recall 读，remember 写，forget 删/清（不可恢复），work 提案，feedback 反馈。值得记的才 remember：以后少了它，会重付这次代价吗？是代码/文档查不到、亲历才知道的吗？两问都过，先总结提炼；流水账/偶发不记。用户说「记住」或认可只是其中一种场景；成功后才能说记下了。记 fragments 时四个字段一起给：phenomenon/condition/tag/kind（别用 content/summary 代替）。recall 必须带 target（或只给 id）；别拿猜的 filter/tag 试探，也别整池拉。',
    'recall=read; remember=write; forget=delete/clear (irreversible); work=propose; feedback=report. Only remember what passes two questions: would missing it make you repay this cost later? Is it something you know only from experience, not code or docs? If both yes, summarize first; skip logs and one-offs. The user saying “remember” or agreeing is only one case; only say “记下了” after success. When recording fragments pass all four: phenomenon/condition/tag/kind (not content/summary). recall needs target (or only id); do not probe with guessed filter/tag, and do not dump the whole pool.',
  ],
  'param.target': [
    'memory=跨项目；user=用户；key=项目关键；session=本会话；facts=产品状态；fragments=候选经验（踩过的坑、验证过的做法、结论；成熟后归纳升格为技能/工具/文档）；其余是程序账本。',
    'memory=cross-project; user=profile; key=project key; session=this session; facts=product state; fragments=candidate lessons (pitfalls, verified practices, conclusions; later consolidated into a skill/tool/doc); the rest are program ledgers.',
  ],
  'param.id': [
    'recall 取全文、remember 改写：稳定轨用 8 位 id；碎片用 recall 显示的 f-… id（#N 只是当次位置，会变）。',
    'recall full text / remember rewrite: 8-char id for stable tracks; f-… id shown by recall for fragments (#N is the current position and shifts).',
  ],
  'param.state': [
    'work 必填：proposed（配 content）/accepted/built（配 graduated_to）/rejected（清旧证据）。',
    'Required for work: proposed (with content) / accepted / built (with graduated_to) / rejected (retires old evidence).',
  ],
  'param.ids': [
    '逗号分隔的 id：recall 用碎片 id 取全文；forget 删条目或碎片（#N 仅兼容当次位置）。',
    'Comma-separated ids: recall fetches fragment full text; forget deletes entries/fragments (#N is positional only).',
  ],
  'param.filter': [
    '筛选子串。',
    'Substring filter.',
  ],
  'param.detail': [
    'fragments：index=紧凑索引（默认），full=全文。',
    'fragments: index=compact index (default), full=full text.',
  ],
  'param.since': ['fragments / pwsh / scripts 起始日期（YYYY-MM-DD，含当日）。', 'fragments / pwsh / scripts from date (YYYY-MM-DD, inclusive).'],
  'param.until': ['fragments / pwsh / scripts 截止日期（YYYY-MM-DD，含当日）。', 'fragments / pwsh / scripts through date (YYYY-MM-DD, inclusive).'],
  'param.limit': ['最多条数（轨30/碎片20/账本20）。', 'Max entries (default 30/20/20).'],
  'param.offset': ['跳过前 N 条。', 'Skip first N.'],
  'param.content': [
    'remember：先总结提炼一条对后续工作有价值的判断/事实/方法/踩坑；feedback：现象、证据、方向，同次相关问题合并成一条按 1) 2) 编号。（fragments 不用 content/summary，改用 phenomenon+condition+tag+kind）。',
    'remember: first summarize and refine one fact/judgment/method/pitfall useful for later work; feedback: symptom, evidence, direction; combine related issues into one numbered report. (fragments do not use content/summary; use phenomenon+condition+tag+kind).',
  ],
  'param.summary': [
    '长条目的检索摘要。',
    'Search summary for a long entry.',
  ],
  'param.kind': [
    'fragments 必填，三选一：knowledge=结论/事实知识（将来落位文档或规则）；experience=踩坑/习惯/判据（将来落位技能）；method=做法/流程/脚本套路（将来落位工具或脚本）。其他轨可选。',
    'Required for fragments, pick one: knowledge=conclusion/fact (lands in docs or rules); experience=pitfall/habit/criterion (lands in a skill); method=practice/flow/script pattern (lands in a tool or script). Optional elsewhere.',
  ],
  'param.tag': [
    'fragments/facts 必填：稳定的短主题名（同一主题复用同一个 tag，便于以后合并归纳）；不要写整句。',
    'Required for fragments/facts: a stable short topic name (reuse the same tag for the same topic so they can be merged); not a full sentence.',
  ],
  'param.branches': [
    'key 分支范围。',
    'Branch scope for key.',
  ],
  'param.phenomenon': [
    'fragments 必填：观察到什么——症状、报错、数值偏差或被拒的行为，具体到后来人能对照。例：按旧阈值 120 判合格，实测 3 个样本恒为 0。',
    'Required for fragments: what you observed — symptom, error, numeric deviation, rejected behavior; concrete enough to recognize later. e.g. old threshold 120 passed, but 3 samples were always 0.',
  ],
  'param.condition': [
    'fragments 必填：在什么条件下成立/适用——触发场合、前提、边界（用来判断换个场景还成不成立）。例：输入来自 32 位进程且数组长度超过 100 万时。',
    'Required for fragments: when it holds — trigger situation, premises, boundary (used to judge whether it applies elsewhere). e.g. input comes from a 32-bit process and the array exceeds 1M items.',
  ],
  'param.graduatedTo': [
    '格式 file:<路径>|skill:<名>|none:<说明>；删碎片必填。',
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
    '这是触发事件，不是当前状态。请现在按入口重读，只有当次结果算数；若仍成立，按 dsh-hone 整理协议（hone:protocol）先只读核对，超限项先提计划并等用户决定。',
    'This is a trigger event, not current state. Re-read through the entry point now; only the fresh result counts. If the condition still holds, follow the dsh-hone consolidation protocol (hone:protocol): verify read-only first, and for over-limit items present a plan and wait for the user’s decision.',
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
    '- 手写 pwsh 使用形状：今天的手写 pwsh 调用量已超过每日阈值。查当前：memory recall target=pwsh 读原始命令样本——**相似性和归类由你做语义判断**（哪些其实是同一类工作、是否值得升格成项目工具/脚本 → action=work state=proposed content=… 并 ask_user；一次性忽略）。程序只记账，不猜相似。',
    '- Handwritten pwsh shapes: today’s handwritten pwsh volume crossed the daily threshold. Check live: memory recall target=pwsh for the raw command samples — **semantic grouping is your job** (which runs are really the same kind of work, and whether it should become a project tool/script → action=work state=proposed content=… then ask_user; ignore one-offs). The program only records; it does not guess similarity.',
  ],
  'attention.eventScripts': [
    '- 手写 py 使用形状（run_py / python -c / .py 脚本）：今天的手写 py 调用量已超过每日阈值。查当前：memory recall target=scripts 读原始样本——**相似性和归类由你做语义判断**（哪些脚本/片段其实是同一类工作、是否值得沉淀成工具或脚本 → action=work state=proposed content=… 并 ask_user；一次性忽略）。程序只记账，不猜相似。',
    '- Handwritten python shapes (run_py / python -c / .py scripts): today’s handwritten python volume crossed the daily threshold. Check live: memory recall target=scripts for the raw samples — **semantic grouping is your job** (which scripts/snippets are really the same kind of work, and whether they should become a tool/script → action=work state=proposed content=… then ask_user; ignore one-offs). The program only records; it does not guess similarity.',
  ],
  'attention.eventWork': [
    '- 重复工作 [{id}] {kind}「{title}」：触发候选条件。查当前：memory recall target=work filter={id}',
    '- Repeated work [{id}] {kind} “{title}”: candidate condition triggered. Check live: memory recall target=work filter={id}',
  ],
  'attention.eventWorkDigest': [
    '- 重复工作候选：触发候选条件（来自 pwsh 命令形状、.py 脚本文件、run_py / python -c 内联代码）。先查当前 memory recall target=work；把多个样本读成同一件工作，先问“是否该升格为项目工具/脚本？”固定验证很适合做成带一个必填小参数的项目工具。该建→写具体提案 action=work state=proposed content=… 并 ask_user；已有工具覆盖→改用并 state=rejected；一次性/误报才 state=rejected。别把 rejected 当白名单。',
    '- Repeated-work candidates triggered: read memory recall target=work; treat the samples as one kind of work and first ask “should this become a project tool/script?” Fixed verification fits a project tool with one required small argument. To build → write a concrete proposal with action=work state=proposed content=… then ask_user; already covered → switch and state=rejected; only one-offs/false positives → rejected. Do not use rejected as an allowlist.',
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
    '脚本 {name} 刚写完跑通——可复用就记一条 method（remember target=fragments）；若是把记忆落位成脚本，forget 删源。',
    'Script {name} was written and then ran — if reusable, record a method (remember target=fragments); if it landed memory, forget the source.',
  ],
  'attention.hintSkillWritten': [
    '技能 {name} 刚写入——若是把记忆/碎片落位进技能，forget 删源；否则可记一条 experience（remember target=fragments）。',
    'Skill {name} was just written — if memory/fragments landed there, forget the sources; otherwise record an experience (remember target=fragments).',
  ],
  'attention.hintFragmentsDue': [
    '这一段已经连续做了 {count} 次工具调用还没记过碎片——若其中踩到坑、验证了做法或被纠正了判据，remember target=fragments（phenomenon、condition、tag、kind 四件套）；确实没有可复用的就忽略。',
    '{count} tool calls in a row since the last fragment — if any pitfall was fixed, a practice verified, or a criterion corrected, remember target=fragments (phenomenon, condition, tag, kind); otherwise ignore.',
  ],
  'hook.compactNudge': [
    '上下文刚压缩完成（{tokens} tokens → 摘要）。趁刚才的经过还记得：有可复用的坑/做法/判据就 remember target=fragments（phenomenon/condition/tag/kind）；产品状态更新 remember facts；纯流水账忽略。摘要摘录已进信号账本（memory recall target=signals）；程序也用同一个模型从摘要自动提炼碎片/facts，每次结果（含返回 None 被丢弃）都记成 compact-extract，可 filter=compact-extract 查看。',
    'Context was just compacted ({tokens} tokens → summary). While it is fresh: record reusable pitfalls/practices/criteria with remember target=fragments (phenomenon/condition/tag/kind); product-state updates with remember facts; skip logs. A summary excerpt is in the signal ledger (memory recall target=signals); the plugin also distilled fragments/facts from it automatically with the same model, and every attempt (including a returned None that was discarded) is recorded as compact-extract — read it with filter=compact-extract.',
  ],
  'hook.interruptNudge': [
    '上一回合（turn {turn}）被用户中断了。如果是因为方向错了、做法不该那样或被喊停：把判据记下来——可复用的坑/做法 remember target=fragments；对用户偏好 remember target=user；然后按用户最新的话继续，别自作主张重来。',
    'The previous turn (turn {turn}) was stopped by the user. If it was stopped because the direction or approach was wrong: record the criterion — reusable pitfall/practice with remember target=fragments; user preference with remember target=user — then continue from the user’s latest words instead of restarting on your own.',
  ],
  'hook.scoldNudge': [
    '用户刚表达了否定/纠正（原话节选：{excerpt}）。停一下：把被纠正的判据记下来——可复用的坑/做法 → remember target=fragments（四件套）；对用户或工作方式的偏好 → remember target=user（或 memory）；只记短的、下次还会用到的，然后先按用户说的改。',
    'The user just rejected or corrected something (excerpt: {excerpt}). Pause: record the corrected criterion — reusable pitfall/practice → remember target=fragments (four fields); preference about the user or way of working → remember target=user (or memory); keep it short and only if it will matter again, then do what the user said first.',
  ],
  'hook.praiseNudge': [
    '用户刚认可了这个做法（原话节选：{excerpt}）。如果这是可复用的方法或判据，remember target=fragments（method/experience，四件套）；一次性客套忽略。',
    'The user just approved this approach (excerpt: {excerpt}). If it is a reusable method or criterion, remember target=fragments (method/experience, four fields); ignore one-off politeness.',
  ],

  // ── on-demand methods ──
  'method.coverage': [
    '覆盖度判法：把重复条目读成同一件工作，先问“能否升格成项目工具/脚本？”能且会反复→写具体提案（重复几次、可做什么工具、替代哪几步；固定验证通常只需一个必填小参数），action=work state=proposed content=… 后用 ask_user 让用户拍板；同意→state=accepted；做出来并验证→state=built graduated_to=…；已有工具/技能覆盖→改用并 state=rejected；一次性/误报才 state=rejected。rejected 只是本次决定，不是屏蔽重复的白名单。',
    'Coverage review: read repeated entries as one kind of work and first ask “can this graduate into a project tool/script?” Recurring and feasible → write a concrete proposal (repeat count, what tool, which steps it replaces; fixed checks usually need one required small argument), record action=work state=proposed content=… then ask_user; approved → state=accepted; built and verified → state=built graduated_to=…; covered by an existing tool/skill → switch to it and state=rejected; only one-offs/false positives → state=rejected. Rejected records this decision, not an allowlist that silences repeated work.',
  ],
  'method.fragments': [
    '归纳五步：扫池找同类→排条件→找共同条件（问原因同不同，不问像不像；找不到就退回）→合成一句能解释全部的话→拿一个没列进来的场景检验（管不住就退回/保留）。两条先合并、三条才归纳；宁可误合并不可漏。归属先看 cwd：默认归来源项目局部；只有别的 cwd 实际也在用才升全局（库/技术通用不算）；局部 key 只在对应 cwd 的会话写。按 kind 落位：knowledge→文档/规则；method→工具/脚本；experience→技能（每次都要在眼前的习惯才留 memory）。落位前先把原文全文与合并后全文写在给用户看的回复正文里，再说清哪几条、共同条件、判据、落到哪、删哪些，然后用 ask_user 只问确认。落位后 forget target=fragments ids=… graduated_to=…。',
    'Five steps: sweep the pool for like causes; list conditions; find the common condition (ask whether the cause is the same, not whether they look alike; bail if none); synthesize one line that explains them all; test on a scenario not in the list (rewrite or keep if it fails). Merge at two, induct at three; rather over-merge than miss. Ownership first by cwd: a fragment with a cwd is local to its source project; promote to global only when other cwds actually use it (a generic library/technique alone is not evidence); write project-local keys only in a session for that cwd. Place by kind: knowledge→doc/rule; method→tool/script; experience→skill (only always-on habits stay in memory). Before placing, write the full source text and full merged text in the reply the user reads, then state which fragments, the common condition, the rule, where it lands, and which get deleted, and use ask_user only for confirmation. Then forget target=fragments ids=… graduated_to=….',
  ],
  'method.skillRefs': [
    '造工具或决定落位时按需用 skill 工具加载：`rule-optimization`（先定形态与落点）、`llm-tool-interface-tuning`（工具接口与成本）、`dsh-system-optimization`（DSH 插件/preset/bundle）。',
    'When building a tool or deciding where a lesson lands, load the matching skill with the skill tool as needed: `rule-optimization` (shape and placement), `llm-tool-interface-tuning` (tool interface and cost), `dsh-system-optimization` (DSH plugin/preset/bundle).',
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
    '记碎片写法（remember target=fragments，四个字段都必填，不要用 content/summary）：phenomenon=观察到什么（症状/报错/数值）；condition=在什么条件下成立（场合/前提/边界）；tag=稳定的短主题名（同主题复用）；kind=knowledge（→文档/规则）| experience（→技能里的习惯/判据）| method（→工具/脚本）。示例：tag="imgui-offscreen-drawlist"，kind="method"，phenomenon="离屏导出漏装四步装配，不报错但画出来是空的"，condition="用 ImDrawList 做无窗口/离屏导出时"。同一主题已有同 tag 的条目就改写它（给 id），不要重复追加。',
    'How to write a fragment (remember target=fragments; all four fields required, do not use content/summary): phenomenon=what you observed (symptom/error/number); condition=when it holds (situation/premises/boundary); tag=stable short topic name (reuse per topic); kind=knowledge (→docs/rules) | experience (→habits/criteria in a skill) | method (→tools/scripts). Example: tag="imgui-offscreen-drawlist", kind="method", phenomenon="the offscreen export skipped one of the four assembly steps: no error, but the drawing came out empty", condition="when using ImDrawList for windowless/offscreen export". If an entry with the same tag exists, rewrite it by id instead of appending again.',
  ],

  'method.signals': [
    '高信号时刻账本（程序自动记，最新在前）：compact=上下文压缩（附摘要摘录）；compact-extract=每次自动提炼的结果（detail=状态 written/none/skipped/unparsed/error，excerpt=模型原始返回，返回 None 也保留；none/unparsed/error 不写记忆）；interrupted=回合被用户中断；praised=用户认可；scolded=用户否定/纠正。只在整理/复盘时查；用 filter 按 kind 筛（如 filter=compact-extract 或 filter=scolded）。它只是线索，不是结论：值得留的另走 remember fragments/key/user。',
    'Signal ledger (program-collected, newest first): compact=context compaction (with summary excerpt); compact-extract=one automatic extraction attempt (detail=status written/none/skipped/unparsed/error, excerpt=raw model reply, including a literal None that was discarded; none/unparsed/error write no memory); interrupted=turn stopped by the user; praised=user approval; scolded=user rejection/correction. Read it only when consolidating or reviewing; filter by kind (e.g. filter=compact-extract or filter=scolded). Clues, not conclusions: record what matters with remember fragments/key/user.',
  ],

  'method.pwshRaw': [
    'pwsh 原始命令流水（最新在前，每条一次调用）。这里只列样本，不做相似性归类——这一步是 LLM 的语义活：读几组样本，判断哪些其实是同一类工作、是否值得升格成项目工具/脚本（action=work state=proposed content=… 并 ask_user）；一次性探索忽略即可。流水按天分片、不自动清理（只有 memory forget 才删）：过了今天也能用 since=YYYY-MM-DD / until=… 回看某天的原始样本。',
    'Raw pwsh command journal (newest first, one row per call). It only lists samples; semantic grouping is the LLM’s job: read the samples, judge which runs are really the same kind of work and whether it deserves a project tool/script (action=work state=proposed content=… then ask_user); ignore one-off exploration. Shards are per local day and never auto-pruned (only memory forget removes rows): after the day ends you can still read it with since=YYYY-MM-DD / until=….',
  ],
  'method.scriptsRaw': [
    '手写 py 原始流水（run_py / python -c / .py 脚本，最新在前，每次执行一条）。程序只记账不做归类：哪些脚本/片段其实是同一类工作、是否值得沉淀成工具或脚本，由你读样本后语义判断（action=work state=proposed content=… 并 ask_user）；一次性分析忽略即可。流水按天分片、不自动清理（只有 memory forget 才删）：过了今天也能用 since=YYYY-MM-DD / until=… 回看某天的原始样本。',
    'Raw handwritten python journal (run_py / python -c / .py scripts, newest first, one row per run). The program only records; grouping is yours: read the samples and judge which scripts/snippets are really the same kind of work and whether they deserve a tool/script (action=work state=proposed content=… then ask_user); ignore one-off analysis. Shards are per local day and never auto-pruned (only memory forget removes rows): after the day ends you can still read it with since=YYYY-MM-DD / until=….',
  ],
  'method.workDecisions': [
    'work 是 LLM 自己写下的重复工作判断（action=work）：先 state=proposed + content（写清是哪一类工作、可做什么工具、替代哪几步）→ ask_user → accepted → built（graduated_to）或 rejected。程序不生成候选，也不按相似性计数。',
    'work holds the LLM-authored repeated-work decisions (action=work): first state=proposed + content (what kind of work, what tool, which steps it replaces) → ask_user → accepted → built (graduated_to) or rejected. The program generates no candidates and counts no similarity.',
  ],

  // ── tool messages ──
  'msg.unknownAction': ['未知 action：{action}（recall/remember/forget/work/feedback）', 'Unknown action: {action} (recall/remember/forget/work/feedback)'],
  'msg.operationFailed': ['操作失败：{error}', 'Operation failed: {error}'],
  'msg.feedbackEmpty': ['feedback 需要 content（写现象、证据和改进方向）', 'feedback needs content (symptom, evidence, and improvement direction)'],
  'msg.feedbackNoSession': ['feedback 需要会话 id，当前拿不到', 'feedback needs a session id; none available'],
  'msg.feedbackNoTarget': ['feedback 未配置维护会话（缺少 FEEDBACK_TARGET.txt）', 'feedback has no maintenance session (FEEDBACK_TARGET.txt is missing)'],
  'msg.feedbackSelf': ['当前会话就是维护会话，不向自己转发反馈', 'this is the maintenance session; feedback is not forwarded to itself'],
  'msg.feedbackUnavailable': ['feedback 的跨会话通道不可用（sessionController 缺失）', 'the cross-session feedback channel is unavailable (sessionController is missing)'],
  'msg.feedbackSent': ['反馈已投给维护会话（编号 {id}）', 'feedback sent to the maintenance session (id {id})'],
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
  'msg.fragmentMissing': ['碎片需要 phenomenon、condition、tag、kind', 'Fragments require phenomenon, condition, tag, kind'],
  'msg.fragmentKindInvalid': ['碎片 kind 必须是 knowledge/experience/method', 'Fragment kind must be knowledge/experience/method'],
  'msg.fragmentAdded': ['已记碎片（tag={tag}；池内同 tag {count} 条）。同 tag 到 2 条可考虑合并、3 条归纳升格（写法见 recall target=fragments）。', 'Fragment recorded (tag={tag}; {count} with that tag). At 2 consider merging; at 3 consolidate and graduate (format: see recall target=fragments).'],
  'msg.fragmentRewritten': ['已改写碎片 #{index}（未新增）', 'Fragment #{index} rewritten (no new entry)'],
  'msg.fragmentRewrittenStable': ['已改写碎片 [{id}]（原地，未新增）', 'Fragment [{id}] rewritten (no new entry)'],
  'msg.fragmentBadId': ['碎片 id 格式不对：{id}（用 recall 的 f-… id 或 #N）', 'Invalid fragment id: {id} (use the f-… id from recall, or #N)'],
  'msg.fragmentIdNotFound': ['没有第 #{index} 条碎片（#N 是位置，会移位；建议用 recall 的 f-… id）', 'No fragment #{index} (#N is positional and shifts; prefer the f-… id from recall)'],
  'msg.fragmentStableNotFound': ['没有找到碎片 [{id}]（请重新 recall）', 'No fragment with id [{id}] (recall again)'],
  'msg.fragmentDetailInvalid': ['detail 只能是 index 或 full。', 'detail must be index or full.'],
  'msg.fragmentIndexHint': ['索引模式：全文用 ids=<f-…,…> 或 detail=full；可按 tag/kind/since/until/filter 筛。', 'Index mode: get full text with ids=<f-…,…> or detail=full; filter by tag/kind/since/until/filter.'],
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
  'msg.pwshUsage': ['今日手写 pwsh 已记录 {today} 次；原始流水共 {ledger} 条（最早 {oldest}），不自动清理。可用 since/until 指定某天回看，再自己做语义归类。', 'Handwritten pwsh recorded today: {today}; the raw journal holds {ledger} rows (oldest {oldest}) and is never auto-pruned. Use since/until to read a specific day, then group it semantically yourself.'],
  'msg.scriptsUsage': ['今日手写 py（run_py / python -c / .py）已记录 {today} 次；原始样本共 {ledger} 条（最早 {oldest}），不自动清理——每次执行各存一条原文，不做指纹归并；可用 since/until 指定某天回看。', 'Handwritten python recorded today (run_py / python -c / .py): {today}; raw samples total {ledger} rows (oldest {oldest}) and are never auto-pruned — one verbatim row per run, no fingerprint merging; use since/until to read a specific day.'],
  'msg.recallNoTarget': ['recall 需要 target（memory/user/key/session/facts/fragments/failures/scripts/pwsh/artifacts/work/tools），或只给 id 取单条全文；只给 filter/tag 不行。', 'recall needs target (memory/user/key/session/facts/fragments/failures/scripts/pwsh/artifacts/work/tools), or only id for one full entry; filter/tag alone is not valid.'],
  'msg.recallEmptyHint': ['没有匹配：不要再换关键词猜（每次 recall 都是一整轮请求）。先看索引有什么：memory recall target={target}（不带 filter）；或直接看快照里已注入的摘要。', 'No match: do not retry with other guessed keywords (each recall is a full request). Browse the index first: memory recall target={target} (no filter), or read the injected snapshot summaries.'],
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
