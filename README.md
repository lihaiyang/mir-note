# mir-note

**用户与 Mirai 共同记录的备忘插件**（MIR 插件）。

一个纯 Markdown 的笔记库：一笔记一个文件，人可读、可 diff、可 git；侧栏「备忘」面板给用户看和改，6 个 MCP 工具给 Mirai 读写，两边共用同一个库、同一个 `rev` 乐观锁。

---

## 存储布局

```
~/.mir/mir-note/                默认数据目录（可由 MIR_NOTE_DATA_DIR 覆盖）
├── notes/<id>.md               一笔记一个文件（真相源）
├── .trash/<id>.md              软删除 = 移入这里（可恢复）
└── .meta/index.json            轻量索引（缓存，可全量 scan 重建，不是真相源）
```

- `<id>` = `YYYY-MM-DD-<4 位随机 base36>`，例如 `2026-12-19-a1b2`。
- 写入统一走**同目录临时文件 + 原子 rename**，文件权限 `0600`。
- frontmatter 用自写的极简解析/序列化（无第三方依赖）：只有**文件开头的第一个 `---` 块**是 frontmatter，所以正文里出现 `---`（水平线、追加的时间线条目）永远不会破坏解析。

```yaml
---
id: 2026-12-19-a1b2
title: "标题"
tags: [mir, plugin]
createdBy: user          # user | mirai
createdAt: 2026-12-19T10:00:00Z
updatedAt: 2026-12-19T10:02:11Z
rev: 3                   # 每次写 +1，乐观锁
pinned: false
source: session:ce8071cf # 可选
---
```

### 数据目录如何确定

- 默认 `~/.mir/mir-note`（**纯 Markdown、可 git、用户能直接翻**）。
- `MIR_NOTE_DATA_DIR` 可覆盖：MIR 拉起 MCP 时会传 `${pluginDataDir}`；面板主进程与 MCP 用同一个 `resolveNoteDataDir()`，规则是**规范目录 `~/.mir/mir-note` 优先**——只有「规范目录还不存在、而传入的目录已经有 `notes/` 或 `.meta/`」时才用传入的那个。所以 UI 与 MCP 始终落在同一个库上。

### 与剪藏目录的约定（只读）

`note_search` 除了扫备忘库，还会**只读扫描**剪藏目录（`~/.mir/clips`，可用 `MIR_CLIP_DIR` 覆盖）里的 Markdown：

- 命中结果显示 `source: "clip"`，并读出 frontmatter 的 `title` / `url` / `clippedAt`。
- **读/写只对备忘库内的笔记生效**，剪藏文件永远不被改写：`note_read` / `note_write` / `note_delete` 对剪藏 id 无效。

这样剪藏插件完全不需要知道 note 的存在。

---

## MCP 工具（6 个）

| 工具 | 参数 | 行为 |
|---|---|---|
| `note_list` | `{ tag?, createdBy?, since?, limit?=30, offset? }` | 更新时间倒序摘要列表（id / 标题 / 标签 / 作者 / 更新时间 / 首行摘要） |
| `note_search` | `{ query, limit?=10 }` | 标题+标签+正文子串检索（标题/标签命中优先，返回 snippet），同时扫剪藏目录 |
| `note_read` | `{ id }` | 读全文（frontmatter + 正文 + 原始文件内容） |
| `note_append` | `{ id, text }` | 向已有笔记追加一条时间线条目 `\n\n---\n<ISO 时间戳> <text>`；**不需要 rev、无冲突风险，最常用** |
| `note_write` | `{ id?, title, body?, tags?, createdBy:'mirai', rev? }` | 新建（不给 id 自动生成）或整体改写；**改已存在的必须带 `rev`**，不匹配返回 `{ conflict: true, current }` 且**不写盘** |
| `note_delete` | `{ id }` | 软删除 → `.trash/`，更新索引 |

写盘前会做**密钥擦除**（`sk-*`、`gh?[_]*`、`xox?-*`、`AKIA*`、`Authorization` 头、`token=`/`api_key=` 之类键值、JWT 形态），命中就替换成 `***REDACTED***`，并在返回里带上 `redacted: true`。

---

## 面板 UI

- 全局侧栏入口：`panels.registerGlobal({ id: 'mir-note', label: '备忘', subtitle: 'Notes', icon: '📝', order: 46 })`。
- 命令：`mir-note:open`（打开面板）、`mir-note:quick-capture`（打开面板并聚焦「记一笔」输入框）。
- 顶栏一行：`记一笔…（回车即存）` + 搜索框 + `＋` 新建。**没有**健康度条、标签云、花哨卡片。
- 左栏 Tab：`全部 / 我记的 / Mirai 记的 / 归档`（归档 = `.trash/`，点进去可恢复），下面是一行内联标签下拉筛选 + 紧凑时间线（标题 + 相对时间，单行截断）。
- 中间详情：Markdown 预览（自写轻量渲染 `src/shared/markdown.js`，先转义再渲染，只放行 http/https/mailto 链接）→ 点正文进 `textarea` 编辑，`⌘S` / 失焦保存 → **保存带 rev**。
- 冲突处理：保存返回 `{ conflict: true }` 时顶部出现一行「Mirai 刚改过这一条：[查看最新] [覆盖] [放弃]」，**绝不静默覆盖**。
- 主进程 IPC：`note:list` / `note:get` / `note:save`（带 rev）/ `note:append` / `note:delete` / `note:search` / `note:restore`，渲染侧通过 `ctx.ipc.invoke` 调用。

---

## 与 mir-wiki / mir_remember 的分工（重要）

这个插件存在的意义就是把「记什么、记到哪」分清楚，三层各管一摊：

| 层 | 内容 | 形态 | 谁看得到 |
|---|---|---|---|
| **`mir_remember`（核心记忆）** | **只写对 Mirai 长期成立的偏好 / 约定 / 环境事实** | 进 system prompt，有字数与条数预算 | 只有 Mirai（每次会话自动加载） |
| **`mir-note`（本插件）** | **用户可见、成篇、可被引用的事实与资料**：结论、决定、清单、会议记录、链接、排错过程 | 纯 Markdown 文件 + 侧栏面板 | 用户 + Mirai（MCP 工具） |
| **`mir-wiki`** | **体系化的知识沉淀**：按主题聚合、可被引用为知识条目 | 结构化知识条目 | 用户 + Mirai |

硬规则：

1. **禁止把 note 的内容再抄进核心记忆**——核心记忆里最多留一行指针（「<主题> 见 note 2026-12-19-a1b2」），正文留在 note。
2. 反过来也不要把核心记忆的偏好条目整篇搬进 note 充数。
3. 一句话判断「记到哪」：**「我以后怎么做事」→ `mir_remember`；「随手记 / 用户会翻 / 要给用户看」→ note；「体系化知识沉淀、要被引用成知识条目」→ wiki。**
4. 绝不记录：密码 / 密钥 / token / 授权码（写进 note 也会被擦掉）、一次性闲聊、临时状态。

这些分工规则同时写在 `rules/AGENTS.md` 和 `skills/note/SKILL.md` 里——因为 rules 对主会话（assistant-main）不生效、skills 对所有会话生效，所以**关键规则两边都写一份**。

---

## 开发

```bash
npm install
npm run check   # node --check 全量语法检查
npm test        # node:test 自测（20 条）
npm run build   # vite 构建渲染侧 -> main.js + mir.css；esbuild 打包 main-main.js / mcp-server.js
```

构建产物（`main.js`、`main-main.js`、`mcp-server.js`、`mir.css` 及 `*.map`）不入库。

### 安装到 MIR

插件管理面板里选择「从本地目录安装」，指向本仓库根目录即可（需要先 `npm install && npm run build`）。

### 测试覆盖

| 主题 | 覆盖内容 |
|---|---|
| frontmatter | 字段类型解析、序列化（何时加引号）、**正文含 `---` 不破坏解析**、CRLF / 无 frontmatter / 空正文、parse→stringify 往返 |
| id | `YYYY-MM-DD-<4 位>` 格式、40 次生成不重复、id 越界字符被清洗 |
| 写入 | 0600 权限、不留临时文件、**rev 冲突返回 `{ conflict: true, current }` 且文件字节与 mtime 都不变**、正确 rev 才 +1 |
| 原子写 | 同目录 tmp + rename、并发写不会出现半成品、最终文件必是完整内容之一 |
| `note_append` | 时间线条目格式 `\n\n---\n<时间戳> <text>`、多次追加累积、不改 frontmatter 与作者、空文本被拒 |
| 删除/恢复 | `.trash/` 软删除、索引移除、`listTrash` 带 `deletedAt`、`restore` 还原 |
| 索引 | `index.json` 删掉/写坏/手工丢文件进 `notes/` 都能重建，且 `list` 按 `updatedAt` 排序 |
| 检索 | 标题 > 标签 > 正文的排序、snippet、limit、**vault + 剪藏目录都命中且标记 `source: "clip"`**、剪藏只读 |
| 路径 | `MIR_NOTE_DATA_DIR` / `MIR_CLIP_DIR` 覆盖与 `~` 展开、规范目录优先规则 |
| 工具层 | 6 个工具的创建/读取/追加/冲突/改写/检索/删除全链路 |
| 脱敏 | `sk-*` / `Bearer` / GitHub 形态 / `api_key=` 都被擦除，普通正文保留 |
| 渲染 | 标题/列表/代码块/引用/分隔线/链接渲染，`<script>` 与 `javascript:` 链接被拦 |

---

## 目录结构

```
mir-note/
├── plugin.json                    MIR 插件清单（mcpServers / skills / rules）
├── package.json                   npm 脚本与依赖
├── scripts/build.mjs              vite 渲染侧 + esbuild 主进程/MCP 打包
├── src/
│   ├── shared/
│   │   ├── frontmatter.js         极简 frontmatter 解析/序列化
│   │   ├── note-store.js          笔记库：原子写 / rev 乐观锁 / 索引 / 回收站 / 检索
│   │   ├── clips.js               剪藏目录只读扫描
│   │   ├── note-tools.js          6 个工具的纯函数实现（MCP 与测试共用）
│   │   ├── paths.js               数据目录 / 剪藏目录解析
│   │   ├── redact.js              密钥擦除
│   │   └── markdown.js            自写轻量 Markdown 渲染（mockdown）
│   ├── main/index.js              主进程 IPC 处理器
│   ├── mcp/server.js              MCP Server（stdio，6 个工具）
│   └── renderer/                  面板：index.js / api.js / styles.css / components/NoteWorkbench.vue
├── skills/note/SKILL.md           给 Mirai 的使用说明（含分工硬规则）
├── rules/AGENTS.md                常驻分工规则
└── test/note.test.mjs             node:test 自测
```

## License

MIT
