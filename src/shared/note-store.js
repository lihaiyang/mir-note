/**
 * Note vault: plain Markdown files on disk, one note per file.
 *
 *   <dataDir>/notes/<id>.md      one note per file (the truth source)
 *   <dataDir>/.trash/<id>.md     soft-deleted notes (restorable)
 *   <dataDir>/.meta/index.json   lightweight listing cache (rebuildable from the notes dir)
 *
 * Every write goes through a temp file in the same directory + atomic rename, with mode 0600.
 */

import { dirname, join, basename, resolve } from 'node:path';
import { randomInt } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile, rename, chmod, stat, unlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { stringifyNote, parseFrontmatter } from './frontmatter.js';
import { scrubSecrets, scrubTags } from './redact.js';
import { searchClips, snippetOf } from './clips.js';

export const INDEX_VERSION = 1;
export const NOTE_ID_RE = /^\d{4}-\d{2}-\d{2}-[a-z0-9]{4}$/;
export const DEFAULT_LIST_LIMIT = 30;
export const DEFAULT_SEARCH_LIMIT = 10;
const ID_ALPHABET_SIZE = 36 ** 4;
const TITLE_MAX = 200;
const TAG_MAX = 24;

export function formatDateStamp(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function isNoteId(id) {
  return NOTE_ID_RE.test(String(id ?? ''));
}

/** Keep ids filesystem-safe: lowercase, `[a-z0-9-]` only. */
export function sanitizeId(id) {
  return String(id ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

export function normalizeTag(tag) {
  return String(tag ?? '')
    .trim()
    .toLowerCase();
}

function toText(value) {
  if (value === null || value === undefined) return '';
  return typeof value === 'string' ? value : String(value);
}

function toTags(value) {
  const list = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(',')
      : [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const clean = toText(item).trim().replace(/\s+/g, ' ');
    if (!clean) continue;
    const key = normalizeTag(clean);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out.slice(0, TAG_MAX);
}

/** Plain-text excerpt (first meaningful line, markdown stripped). */
export function excerptOf(body, maxLength = 120) {
  const flat = String(body ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^[>#\-*+\s]+/gm, ' ')
    .replace(/[*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (flat.length <= maxLength) return flat;
  return `${flat.slice(0, maxLength - 1)}…`;
}

/** Parse a note file into a flat note object. */
export function noteFromRaw(raw, fallbackId = '') {
  const { meta, body, hasFrontmatter } = parseFrontmatter(raw);
  const id = sanitizeId(meta.id) || sanitizeId(fallbackId);
  const revNumber = Number(meta.rev);
  return {
    id,
    title: toText(meta.title),
    tags: toTags(meta.tags),
    createdBy: meta.createdBy === 'user' ? 'user' : 'mirai',
    createdAt: toText(meta.createdAt),
    updatedAt: toText(meta.updatedAt) || toText(meta.createdAt),
    rev: Number.isFinite(revNumber) && revNumber > 0 ? Math.floor(revNumber) : 1,
    pinned: meta.pinned === true,
    source: toText(meta.source),
    body,
    hasFrontmatter
  };
}

/**
 * Write a file via temp-file + atomic rename in the same directory, mode 0600.
 * Exported so tests can assert the atomicity helpers directly.
 */
export async function atomicWrite(filePath, content, { mode = 0o600 } = {}) {
  const dir = dirname(filePath);
  await mkdir(dir, { recursive: true });
  const tmp = join(dir, `.${basename(filePath)}.tmp-${process.pid}-${Date.now()}-${randomInt(0, 1e9)}`);
  await writeFile(tmp, content, { mode });
  try {
    await chmod(tmp, mode);
  } catch {
    // ignore chmod failures on exotic filesystems
  }
  await rename(tmp, filePath);
  return filePath;
}

export class NoteStore {
  constructor({ dataDir, clipsDir = null, now = () => new Date() } = {}) {
    if (!dataDir) throw new Error('NoteStore requires dataDir');
    this.dataDir = resolve(dataDir);
    this.clipsDir = clipsDir ? resolve(clipsDir) : null;
    this.now = now;
  }

  get notesDir() {
    return join(this.dataDir, 'notes');
  }

  get trashDir() {
    return join(this.dataDir, '.trash');
  }

  get metaDir() {
    return join(this.dataDir, '.meta');
  }

  get indexPath() {
    return join(this.metaDir, 'index.json');
  }

  notePath(id) {
    return join(this.notesDir, `${sanitizeId(id)}.md`);
  }

  async ensureDirs() {
    await mkdir(this.notesDir, { recursive: true });
    await mkdir(this.trashDir, { recursive: true });
    await mkdir(this.metaDir, { recursive: true });
  }

  async listNoteFiles() {
    if (!existsSync(this.notesDir)) return [];
    const names = await readdir(this.notesDir);
    return names.filter((name) => name.toLowerCase().endsWith('.md')).sort();
  }

  /** `YYYY-MM-DD-<4 random base36 chars>`, guaranteed not to collide on disk. */
  async newId(date = this.now()) {
    const stamp = formatDateStamp(date);
    for (let attempt = 0; attempt < 64; attempt += 1) {
      const suffix = randomInt(0, ID_ALPHABET_SIZE).toString(36).padStart(4, '0');
      const id = `${stamp}-${suffix}`;
      if (!existsSync(this.notePath(id)) && !existsSync(join(this.trashDir, `${id}.md`))) return id;
    }
    throw new Error('无法生成唯一笔记 ID，请稍后重试');
  }

  async readNote(id) {
    const clean = sanitizeId(id);
    if (!clean) throw new Error('缺少笔记 id');
    const file = this.notePath(clean);
    let raw;
    try {
      raw = await readFile(file, 'utf-8');
    } catch (err) {
      if (err?.code === 'ENOENT') throw new Error(`笔记不存在: ${clean}`);
      throw err;
    }
    const note = noteFromRaw(raw, clean);
    note.raw = raw;
    return note;
  }

  async readNoteOrNull(id) {
    try {
      return await this.readNote(id);
    } catch {
      return null;
    }
  }

  // ---------------------------------------------------------------- index

  async readIndex() {
    if (!existsSync(this.indexPath)) return null;
    try {
      const parsed = JSON.parse(await readFile(this.indexPath, 'utf-8'));
      if (!parsed || parsed.version !== INDEX_VERSION || !Array.isArray(parsed.notes)) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  async writeIndex(notes) {
    const payload = {
      version: INDEX_VERSION,
      updatedAt: this.now().toISOString(),
      builtAtMs: Date.now(),
      count: notes.length,
      notes
    };
    await atomicWrite(this.indexPath, `${JSON.stringify(payload, null, 2)}\n`);
    return payload;
  }

  /** Full rebuild from the notes directory — the truth source. */
  async rebuildIndex() {
    await this.ensureDirs();
    const files = await this.listNoteFiles();
    const notes = [];
    for (const file of files) {
      try {
        const raw = await readFile(join(this.notesDir, file), 'utf-8');
        const note = noteFromRaw(raw, file.replace(/\.md$/i, ''));
        notes.push(indexEntry(note));
      } catch {
        // skip unreadable files
      }
    }
    return this.writeIndex(notes);
  }

  /** Index entries, rebuilding when the cache is missing / out of sync with the directory. */
  async ensureIndex() {
    const cached = await this.readIndex();
    if (!cached) return (await this.rebuildIndex()).notes;
    const files = await this.listNoteFiles();
    if (files.length !== cached.notes.length) return (await this.rebuildIndex()).notes;
    try {
      const info = await stat(this.notesDir);
      if (info.mtimeMs > (cached.builtAtMs ?? 0) + 50) return (await this.rebuildIndex()).notes;
    } catch {
      // ignore stat failures
    }
    return cached.notes;
  }

  async upsertIndexEntry(note) {
    const cached = await this.readIndex();
    const notes = cached ? cached.notes.slice() : (await this.rebuildIndex()).notes.slice();
    const entry = indexEntry(note);
    const at = notes.findIndex((item) => item.id === entry.id);
    if (at >= 0) notes[at] = entry;
    else notes.push(entry);
    await this.writeIndex(notes);
    return entry;
  }

  async removeIndexEntry(id) {
    const cached = await this.readIndex();
    const notes = cached ? cached.notes.filter((item) => item.id !== id) : (await this.rebuildIndex()).notes;
    await this.writeIndex(notes);
  }

  // ---------------------------------------------------------------- reads

  async list({ tag, createdBy, since, limit = DEFAULT_LIST_LIMIT, offset = 0 } = {}) {
    const entries = await this.ensureIndex();
    let items = entries.slice();
    const wantTag = normalizeTag(tag);
    if (wantTag) items = items.filter((n) => (n.tags || []).some((t) => normalizeTag(t) === wantTag));
    if (createdBy) items = items.filter((n) => n.createdBy === createdBy);
    if (since) {
      const ts = Date.parse(String(since));
      if (!Number.isNaN(ts)) items = items.filter((n) => (Date.parse(n.updatedAt) || 0) >= ts);
    }
    items.sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0));
    const total = items.length;
    const start = Math.max(0, Number(offset) || 0);
    const take = Math.max(0, Number(limit) || DEFAULT_LIST_LIMIT);
    return { total, notes: items.slice(start, start + take) };
  }

  /** Tag histogram (name + count), most used first. */
  async tagCounts() {
    const entries = await this.ensureIndex();
    const counts = new Map();
    for (const entry of entries) {
      for (const tag of entry.tags || []) {
        counts.set(tag, (counts.get(tag) || 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }

  async listTrash() {
    if (!existsSync(this.trashDir)) return [];
    const names = (await readdir(this.trashDir)).filter((name) => name.toLowerCase().endsWith('.md'));
    const out = [];
    for (const name of names) {
      const full = join(this.trashDir, name);
      try {
        const [raw, info] = await Promise.all([readFile(full, 'utf-8'), stat(full)]);
        const note = noteFromRaw(raw, name.replace(/\.md$/i, ''));
        out.push({ ...note, trashFile: name, deletedAt: new Date(info.mtimeMs).toISOString() });
      } catch {
        // skip unreadable trash entry
      }
    }
    out.sort((a, b) => Date.parse(b.deletedAt) - Date.parse(a.deletedAt));
    return out;
  }

  // ---------------------------------------------------------------- writes

  /**
   * Create a new note (no `id`) or rewrite an existing one.
   * Rewriting requires `rev`; a mismatch returns `{ conflict: true, current }` without writing.
   */
  async write(input = {}) {
    await this.ensureDirs();
    const nowIso = this.now().toISOString();
    const requestedId = input.id ? sanitizeId(input.id) : '';
    if (input.id && !requestedId) throw new Error(`非法笔记 id: ${input.id}`);
    const existing = requestedId ? await this.readNoteOrNull(requestedId) : null;

    if (existing) {
      const provided = input.rev;
      if (provided === undefined || provided === null || Number(provided) !== existing.rev) {
        return { conflict: true, current: publicMeta(existing) };
      }
    }

    const titleRes = scrubSecrets(input.title === undefined ? (existing?.title ?? '') : String(input.title));
    const bodyRes = scrubSecrets(input.body === undefined ? (existing?.body ?? '') : String(input.body));
    const tagsRes = scrubTags(input.tags === undefined ? (existing?.tags ?? []) : toTags(input.tags));
    const sourceRes = scrubSecrets(input.source === undefined ? (existing?.source ?? '') : String(input.source));
    const redacted = titleRes.redacted || bodyRes.redacted || tagsRes.redacted;

    const note = {
      id: existing ? existing.id : requestedId || (await this.newId()),
      title: titleRes.text.trim().slice(0, TITLE_MAX),
      tags: tagsRes.tags,
      body: bodyRes.text,
      createdBy: existing
        ? existing.createdBy
        : String(input.createdBy ?? 'mirai') === 'user'
          ? 'user'
          : 'mirai',
      createdAt: existing?.createdAt || nowIso,
      updatedAt: nowIso,
      rev: existing ? existing.rev + 1 : 1,
      pinned: input.pinned === undefined ? Boolean(existing?.pinned) : input.pinned === true,
      source: sourceRes.text.trim()
    };

    const content = stringifyNote(note);
    await atomicWrite(this.notePath(note.id), content);
    await this.upsertIndexEntry(note);
    return { conflict: false, redacted, note: { ...note, raw: content } };
  }

  /** Append one timeline entry: `\n\n---\n<ISO timestamp> <text>`. */
  async append({ id, text } = {}) {
    const clean = sanitizeId(id);
    if (!clean) throw new Error('note_append 需要 id');
    const entryText = scrubSecrets(String(text ?? '').trim()).text;
    if (!entryText) throw new Error('追加内容不能为空');

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const current = await this.readNote(clean);
      const stamp = this.now().toISOString();
      const body = `${current.body.replace(/\s+$/, '')}\n\n---\n${stamp} ${entryText}`;
      const res = await this.write({
        id: current.id,
        rev: current.rev,
        title: current.title,
        body,
        tags: current.tags,
        pinned: current.pinned,
        source: current.source
      });
      if (!res.conflict) return { ...res, appendedAt: stamp };
      // rev raced with another writer — re-read and retry once
    }
    throw new Error('追加失败：笔记正被其他写入者修改，请重试');
  }

  async remove(id) {
    const clean = sanitizeId(id);
    if (!clean) throw new Error('缺少笔记 id');
    const file = this.notePath(clean);
    if (!existsSync(file)) throw new Error(`笔记不存在: ${clean}`);
    await mkdir(this.trashDir, { recursive: true });
    let target = join(this.trashDir, `${clean}.md`);
    if (existsSync(target)) target = join(this.trashDir, `${clean}.${Date.now()}.md`);
    await rename(file, target);
    await this.removeIndexEntry(clean);
    return { id: clean, deleted: true, trashFile: basename(target) };
  }

  async restore(id) {
    const clean = sanitizeId(id);
    if (!clean) throw new Error('缺少笔记 id');
    if (!existsSync(this.trashDir)) throw new Error(`回收站里没有: ${clean}`);
    const names = await readdir(this.trashDir);
    const candidates = names
      .filter((name) => name === `${clean}.md` || name.startsWith(`${clean}.`))
      .sort((a, b) => (a === `${clean}.md` ? -1 : b === `${clean}.md` ? 1 : b.localeCompare(a)));
    if (!candidates.length) throw new Error(`回收站里没有: ${clean}`);
    const source = join(this.trashDir, candidates[0]);
    const raw = await readFile(source, 'utf-8');
    const note = noteFromRaw(raw, clean);
    if (existsSync(this.notePath(note.id))) throw new Error(`笔记已存在，无法恢复: ${note.id}`);
    await mkdir(this.notesDir, { recursive: true });
    await atomicWrite(this.notePath(note.id), raw);
    await unlink(source).catch(() => {});
    await this.upsertIndexEntry(note);
    return { note: { ...note, raw } };
  }

  // ---------------------------------------------------------------- search

  /** Substring search over the vault (and read-only clip dir when configured). */
  async search({ query, limit = DEFAULT_SEARCH_LIMIT, includeClips = true } = {}) {
    const q = String(query ?? '').trim();
    if (!q) return { query: '', total: 0, vaultHits: 0, clipHits: 0, results: [] };
    const needle = q.toLowerCase();
    const entries = await this.ensureIndex();

    const vault = [];
    for (const entry of entries) {
      const note = await this.readNoteOrNull(entry.id);
      if (!note) continue;
      let score = 0;
      if (note.title.toLowerCase().includes(needle)) score += 100;
      if (note.tags.some((tag) => tag.toLowerCase().includes(needle))) score += 50;
      const bodyHit = note.body.toLowerCase().includes(needle);
      if (bodyHit) score += 10;
      if (note.pinned) score += 1;
      if (score <= 0) continue;
      vault.push({
        source: 'vault',
        id: note.id,
        title: note.title,
        tags: note.tags,
        createdBy: note.createdBy,
        updatedAt: note.updatedAt,
        rev: note.rev,
        snippet: bodyHit ? snippetOf(note.body, q) : excerptOf(note.body, 120),
        score
      });
    }
    vault.sort((a, b) => b.score - a.score || String(b.updatedAt).localeCompare(String(a.updatedAt)));

    let clips = [];
    if (includeClips && this.clipsDir) {
      clips = await searchClips({ dir: this.clipsDir, query: q, limit });
    }

    const merged = [...vault, ...clips]
      .sort((a, b) => b.score - a.score || String(b.updatedAt || b.clippedAt || '').localeCompare(String(a.updatedAt || a.clippedAt || '')))
      .slice(0, Math.max(1, Number(limit) || DEFAULT_SEARCH_LIMIT));

    return {
      query: q,
      total: vault.length + clips.length,
      vaultHits: vault.length,
      clipHits: clips.length,
      results: merged
    };
  }
}

export function indexEntry(note) {
  return {
    id: note.id,
    title: note.title,
    tags: note.tags || [],
    createdBy: note.createdBy,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
    rev: note.rev,
    pinned: Boolean(note.pinned),
    source: note.source || '',
    excerpt: excerptOf(note.body)
  };
}

/** The compact "who changed it" view returned with a rev conflict. */
export function publicMeta(note) {
  return { id: note.id, rev: note.rev, title: note.title, updatedAt: note.updatedAt };
}
