import { homedir } from 'node:os';
import { NoteStore } from '../shared/note-store.js';
import { resolveNoteDataDir, resolveClipsDir } from '../shared/paths.js';

let active = null;

function wrap(fn) {
  return async (...args) => {
    try {
      const data = await fn(...args);
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  };
}

export async function activate(ctx) {
  const home = ctx?.paths?.home || homedir();
  const dataDir = resolveNoteDataDir({ env: process.env, home });
  const clipsDir = resolveClipsDir({ env: process.env, home });
  const store = new NoteStore({ dataDir, clipsDir });
  await store.ensureDirs();

  active = { store, ctx, dataDir, clipsDir };

  ctx.ipc.registerHandler(
    'note:list',
    wrap(async (params = {}) => {
      if (params?.trash) {
        const notes = await store.listTrash();
        return { notes, total: notes.length, trash: true, tags: [] };
      }
      const res = await store.list(params || {});
      return { ...res, trash: false, tags: await store.tagCounts() };
    })
  );

  ctx.ipc.registerHandler(
    'note:get',
    wrap(async (id) => {
      const note = await store.readNote(id);
      return { note };
    })
  );

  ctx.ipc.registerHandler(
    'note:save',
    wrap(async (input = {}) => {
      const res = await store.write({
        id: input.id,
        title: input.title,
        body: input.body,
        tags: input.tags,
        createdBy: input.createdBy,
        pinned: input.pinned,
        source: input.source,
        rev: input.rev
      });
      if (res.conflict) return { conflict: true, current: res.current };
      return { conflict: false, note: res.note, redacted: Boolean(res.redacted) };
    })
  );

  ctx.ipc.registerHandler(
    'note:append',
    wrap(async (params = {}) => {
      const res = await store.append({ id: params.id, text: params.text });
      return { appendedAt: res.appendedAt, note: res.note, redacted: Boolean(res.redacted) };
    })
  );

  ctx.ipc.registerHandler(
    'note:delete',
    wrap(async (id) => store.remove(id))
  );

  ctx.ipc.registerHandler(
    'note:restore',
    wrap(async (id) => store.restore(id))
  );

  ctx.ipc.registerHandler(
    'note:search',
    wrap(async (params = {}) => store.search({ query: params.query, limit: params.limit }))
  );

  ctx.logger?.info?.(`mir-note main plugin activated (vault at ${dataDir})`);
}

export async function deactivate() {
  active = null;
}
