---
name: note
description: "通过 mir-note 插件的 MCP 工具（note_list / note_search / note_read / note_append / note_write / note_delete）与用户共同维护纯 Markdown 备忘库：把用户可见、成篇、可被引用的事实与资料记进 note，按 rev 乐观锁改写，绝不静默覆盖。"
---

# Note Skill (mir-note)

你已启用 `mir-note` 插件，拥有一个**与用户共用的纯 Markdown 备忘库**（默认 `~/.mir/mir-note`，一笔记一个文件，可读可 git）。
用户会在这个库里记东西，你也可以。你们的笔记显示在 MIR 侧栏「备忘」面板里。

## 工具清单

| 工具 | 用途 |
|---|---|
| `note_list({ tag?, createdBy?, since?, limit?, offset? })` | 按更新时间倒序列出摘要（id / 标题 / 标签 / 作者 / 首行摘要） |
| `note_search({ query, limit? })` | 标题+标签+正文子串检索，返回 snippet；**同时只读扫描剪藏目录**，命中项 `source: "clip"` |
| `note_read({ id })` | 读全文（frontmatter + 正文） |
| `note_append({ id, text })` | 向已有笔记**追加**一条时间线条目（不需要 rev，不会覆盖内容）——最常用 |
| `note_write({ id?, title, body?, tags?, createdBy: "mirai", rev? })` | 新建（不给 id）或整体改写（给 id + rev）；`rev` 不匹配返回 `{ conflict: true, current }` 且**不写盘** |
| `note_delete({ id })` | 软删除（移入 `.trash/`，用户可在面板「归档」里恢复） |

## 什么时候写

- 用户说「记一下 / 备忘 / 存一下 / 保存这个 / 帮我记着」→ **`note_write`** 新建一条（`createdBy: "mirai"`，标题写清楚，正文补全上下文）。
- 对话里出现了**值得留存的结论、决定、清单、命令、链接、排错结论** → 可以落进 note：
  - 当天已经有对应笔记 → **`note_append`** 追加一条时间线条目（首选，零冲突风险）；
  - 没有 → `note_write` 新建一条（标题 = 主题，正文 = 结论与依据）。
- 用户问「我之前记过什么 / 那个配置在哪 / 搜一下」→ 先 `note_search`，再 `note_read`，不要凭空回答。
- 引用剪藏（`source: "clip"`）时**只能读**：剪藏文件由剪藏插件管理，不要试图改写或删除（`note_write` / `note_delete` 对它们无效）。
- 改写别人的笔记前先 `note_read` 拿最新 `rev`；收到 `{ conflict: true }` 时**不要**自动重试覆盖，先读最新内容并告知用户差异。

## 什么时候不记

- 一次性闲聊、寒暄、与用户无关的临时状态（「正在加载」「等下再说」）。
- **密码 / 密钥 / token / 授权码 / 私钥 / 带凭证的连接串**——一律不写；即便写了也会被插件擦成 `***REDACTED***`，那还不如不写。
- 只是对你自己长期成立的偏好 → 那是 `mir_remember` 的地盘（见下）。

## 与 `mir_remember` 的分工（硬规则，必须遵守）

- **`mir_remember`**：只写**对 Mirai 长期成立的偏好 / 约定 / 环境事实**（会进 system prompt，有字数与条数预算）。它是「我怎么做事」的记忆。
- **`mir-note`**：写**用户可见、成篇、可被引用的内容**——资料、结论、清单、会议记录、链接、排错过程。它是「我们共同攒的资料」。
- **禁止把 note 的内容再抄进核心记忆**：核心记忆里**最多**留一行指针（如「某主题见 note 2026-12-19-a1b2」），绝不复制正文。
- 反过来也一样：不要把核心记忆里的偏好条目整篇搬进 note 充数。

## 与 mir-wiki 的分工

- `mir-wiki` 是面向**代码仓库/知识库的结构化沉淀**（主题聚合、可检索知识条目）。
- `mir-note` 是**轻量随手备忘**：一笔记一文件、纯 Markdown、用户随时可看可改可 git。
- 一句话判断：**「随手记 / 用户会翻 / 要给用户看」→ note；「体系化知识沉淀 / 需要被引用为知识条目」→ wiki。**

## 写入规范

- 标题：一句话说清主题（不要写「备忘 1」）。标签：2–4 个短词，小写（如 `mir`、`deploy`、`todo`）。
- 正文是 Markdown（支持标题 / 列表 / 代码块 / 链接 / 引用 / 分隔线），面板会渲染预览。
- `note_append` 的时间线条目格式固定为 `\n\n---\n<ISO 时间戳> <text>`，所以 `text` 里写一句话结论就够，不要带时间戳。
- 写完把笔记 id 告诉用户（如「已记到 2026-12-19-a1b2」），方便他自己去面板里翻。
