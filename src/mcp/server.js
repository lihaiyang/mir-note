import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { homedir } from 'node:os';
import { NoteStore } from '../shared/note-store.js';
import { buildNoteTools } from '../shared/note-tools.js';
import { resolveNoteDataDir, resolveClipsDir } from '../shared/paths.js';

function textResult(data) {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
}

function errorResult(err) {
  const msg = err?.message || String(err);
  return { isError: true, content: [{ type: 'text', text: JSON.stringify({ ok: false, error: msg }, null, 2) }] };
}

export function createNoteMcpServer({ dataDir, clipsDir, home = homedir(), store: customStore } = {}) {
  const resolvedDataDir = dataDir || resolveNoteDataDir({ env: process.env, home });
  const resolvedClipsDir = clipsDir || resolveClipsDir({ env: process.env, home });
  const store = customStore || new NoteStore({ dataDir: resolvedDataDir, clipsDir: resolvedClipsDir });
  const tools = buildNoteTools({ store });

  const server = new McpServer({ name: 'mir-note', version: '0.1.0' });

  server.tool(
    'note_list',
    '列出笔记摘要（按更新时间倒序）：id / 标题 / 标签 / 作者(user|mirai) / 更新时间 / 首行摘要。可按 tag、createdBy、since(ISO 时间) 过滤。',
    {
      tag: z.string().optional().describe('可选：按标签过滤'),
      createdBy: z.enum(['user', 'mirai']).optional().describe('可选：按作者过滤（user=用户记的，mirai=AI 记的）'),
      since: z.string().optional().describe('可选：只返回该时间之后更新的笔记（ISO 时间，如 2026-12-01 或 2026-12-01T00:00:00Z）'),
      limit: z.number().int().min(1).max(200).default(30).describe('每页条数，默认 30'),
      offset: z.number().int().min(0).default(0).describe('分页偏移，默认 0')
    },
    async (args) => {
      try {
        return textResult(await tools.note_list(args));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    'note_search',
    '在笔记库中做子串检索（标题+标签+正文，标题/标签命中优先，返回 snippet），同时只读扫描剪藏目录（命中的结果显示 source: "clip"）。',
    {
      query: z.string().describe('搜索关键词'),
      limit: z.number().int().min(1).max(50).default(10).describe('最多返回条数，默认 10')
    },
    async ({ query, limit }) => {
      try {
        return textResult(await tools.note_search({ query, limit }));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    'note_read',
    '读取单条笔记全文（frontmatter 字段 + 正文 + 原始文件内容）。剪藏文件不在此工具范围内。',
    {
      id: z.string().describe('笔记 id，形如 2026-12-19-a1b2')
    },
    async ({ id }) => {
      try {
        return textResult(await tools.note_read({ id }));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    'note_append',
    '向已有笔记追加一条时间线条目（格式：空行 + --- + 时间戳 + 文本），不需要 rev、不会覆盖已有内容，最常用。',
    {
      id: z.string().describe('目标笔记 id'),
      text: z.string().describe('要追加的内容（一句话结论/补充说明/引用）')
    },
    async ({ id, text }) => {
      try {
        return textResult(await tools.note_append({ id, text }));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    'note_write',
    '新建笔记（不传 id 自动生成）或整体改写已有笔记（必须传 rev 做乐观锁）；rev 不匹配时返回 { conflict: true, current } 且不写盘。用户说「记一下/备忘/存一下」时用这个。',
    {
      id: z.string().optional().describe('可选：已有笔记 id；不传则新建'),
      title: z.string().describe('标题'),
      body: z.string().optional().describe('可选：正文（Markdown）'),
      tags: z.array(z.string()).optional().describe('可选：标签数组'),
      createdBy: z.enum(['user', 'mirai']).default('mirai').describe('作者，默认 mirai'),
      rev: z.number().int().min(1).optional().describe('改已有笔记时必填：note_read 拿到的当前 rev'),
      pinned: z.boolean().optional().describe('可选：是否置顶'),
      source: z.string().optional().describe('可选：来源标记，如 session:ce8071cf')
    },
    async (args) => {
      try {
        return textResult(await tools.note_write(args));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    'note_delete',
    '软删除笔记：文件移入 .trash/（可在面板「归档」里恢复），并更新索引。',
    {
      id: z.string().describe('要删除的笔记 id')
    },
    async ({ id }) => {
      try {
        return textResult(await tools.note_delete({ id }));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  return { server, store };
}

async function main() {
  const argDir = process.argv.find((arg) => arg.startsWith('--data-dir='))?.slice('--data-dir='.length);
  const { server } = createNoteMcpServer(argDir ? { dataDir: argDir } : {});
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

const isEntry = (() => {
  try {
    const argv1 = process.argv[1] || '';
    return argv1.endsWith('mcp-server.js') || argv1.endsWith('server.js');
  } catch {
    return false;
  }
})();

if (isEntry) {
  main().catch((err) => {
    console.error('[mir-note-mcp] Fatal error:', err);
    process.exit(1);
  });
}
