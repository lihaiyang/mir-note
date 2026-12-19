/**
 * The six note tools, written as plain functions so that both the MCP server and the tests
 * exercise exactly the same behaviour.
 */

import { DEFAULT_LIST_LIMIT, DEFAULT_SEARCH_LIMIT } from './note-store.js';

export const TOOL_NAMES = [
  'note_list',
  'note_search',
  'note_read',
  'note_append',
  'note_write',
  'note_delete'
];

function fullNote(note) {
  return {
    id: note.id,
    title: note.title,
    tags: note.tags,
    createdBy: note.createdBy,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
    rev: note.rev,
    pinned: note.pinned,
    source: note.source || '',
    body: note.body,
    raw: note.raw
  };
}

function briefNote(note) {
  return {
    id: note.id,
    title: note.title,
    tags: note.tags,
    createdBy: note.createdBy,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
    rev: note.rev,
    pinned: note.pinned,
    source: note.source || ''
  };
}

export function buildNoteTools({ store }) {
  if (!store) throw new Error('buildNoteTools requires a store');

  return {
    /** Newest-first摘要 list, filterable by tag / author / time. */
    async note_list({ tag, createdBy, since, limit = DEFAULT_LIST_LIMIT, offset = 0 } = {}) {
      const res = await store.list({ tag, createdBy, since, limit, offset });
      return {
        ok: true,
        total: res.total,
        count: res.notes.length,
        notes: res.notes.map((entry) => ({
          id: entry.id,
          title: entry.title,
          tags: entry.tags,
          createdBy: entry.createdBy,
          createdAt: entry.createdAt,
          updatedAt: entry.updatedAt,
          rev: entry.rev,
          pinned: entry.pinned,
          source: entry.source || '',
          excerpt: entry.excerpt
        }))
      };
    },

    /** Substring search over title+tags+body; also scans the read-only clip directory. */
    async note_search({ query, limit = DEFAULT_SEARCH_LIMIT } = {}) {
      const res = await store.search({ query, limit });
      return { ok: true, ...res };
    },

    /** Read one vault note in full (frontmatter fields + body + raw file). */
    async note_read({ id } = {}) {
      if (!id) throw new Error('note_read 需要 id');
      const note = await store.readNote(id);
      return { ok: true, note: fullNote(note) };
    },

    /** Append a timestamped timeline entry (no rev needed, no overwrite risk). */
    async note_append({ id, text } = {}) {
      if (!id) throw new Error('note_append 需要 id');
      if (!text || !String(text).trim()) throw new Error('note_append 需要 text');
      const res = await store.append({ id, text });
      return {
        ok: true,
        appendedAt: res.appendedAt,
        redacted: Boolean(res.redacted),
        note: {
          id: res.note.id,
          title: res.note.title,
          rev: res.note.rev,
          updatedAt: res.note.updatedAt
        }
      };
    },

    /** Create a note (no id) or rewrite one (id + rev). Returns `{ conflict: true, current }` on rev mismatch. */
    async note_write(input = {}) {
      const createdBy = input.createdBy === undefined ? 'mirai' : input.createdBy;
      if (!input.id && !String(input.title ?? '').trim()) {
        throw new Error('note_write 新建笔记需要 title');
      }
      const res = await store.write({
        id: input.id,
        title: input.title,
        body: input.body,
        tags: input.tags,
        pinned: input.pinned,
        source: input.source,
        createdBy,
        rev: input.rev
      });
      if (res.conflict) {
        return {
          ok: false,
          conflict: true,
          current: res.current,
          message: 'rev 不匹配：先 note_read 拿到最新内容，再决定是否带新 rev 覆盖'
        };
      }
      return { ok: true, redacted: Boolean(res.redacted), note: briefNote(res.note) };
    },

    /** Soft delete — the file moves to `.trash/` and can be restored from the panel. */
    async note_delete({ id } = {}) {
      if (!id) throw new Error('note_delete 需要 id');
      const res = await store.remove(id);
      return { ok: true, ...res };
    }
  };
}
