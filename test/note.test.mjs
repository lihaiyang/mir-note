import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, readdir, writeFile, mkdir, stat, unlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseFrontmatter, serializeFrontmatter, stringifyNote } from '../src/shared/frontmatter.js';
import { NoteStore, atomicWrite, isNoteId, sanitizeId, NOTE_ID_RE } from '../src/shared/note-store.js';
import { buildNoteTools } from '../src/shared/note-tools.js';
import { resolveNoteDataDir, resolveClipsDir } from '../src/shared/paths.js';
import { scrubSecrets, scrubTags } from '../src/shared/redact.js';
import { renderMarkdown } from '../src/shared/markdown.js';

const SAMPLE = `---
id: 2026-12-19-a1b2
title: "会议结论"
tags: [mir, plugin]
createdBy: user
createdAt: 2026-12-19T10:00:00Z
updatedAt: 2026-12-19T10:02:11Z
rev: 3
pinned: false
source: session:ce8071cf
---

# 结论

- 先做 A
- 再做 B
`;

function clock(start = '2026-12-19T10:00:00Z') {
  let current = Date.parse(start);
  const now = () => new Date(current);
  now.advance = (ms) => {
    current += ms;
  };
  return now;
}

async function withTempDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'mir-note-test-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function makeStore(dir, extra = {}) {
  return new NoteStore({ dataDir: join(dir, 'vault'), clipsDir: extra.clipsDir, now: extra.now || clock() });
}

// ---------------------------------------------------------------- frontmatter

test('frontmatter: parses the documented field set with correct types', () => {
  const { meta, body, hasFrontmatter } = parseFrontmatter(SAMPLE);
  assert.equal(hasFrontmatter, true);
  assert.equal(meta.id, '2026-12-19-a1b2');
  assert.equal(meta.title, '会议结论');
  assert.deepEqual(meta.tags, ['mir', 'plugin']);
  assert.equal(meta.createdBy, 'user');
  assert.equal(meta.createdAt, '2026-12-19T10:00:00Z');
  assert.equal(meta.updatedAt, '2026-12-19T10:02:11Z');
  assert.equal(meta.rev, 3);
  assert.equal(meta.pinned, false);
  assert.equal(meta.source, 'session:ce8071cf');
  assert.ok(body.startsWith('# 结论'));
  assert.ok(body.includes('- 先做 A'));
});

test('frontmatter: a `---` inside the body never breaks parsing', () => {
  const raw = `---
id: 2026-12-19-zzzz
title: "带分隔线的正文"
rev: 2
---

第一段

---

2026-12-19T10:05:00Z 追加的一条

---
id: 9999-99-99-fake
title: "这是正文里的假 frontmatter"
---
`;
  const { meta, body, hasFrontmatter } = parseFrontmatter(raw);
  assert.equal(hasFrontmatter, true);
  assert.equal(meta.id, '2026-12-19-zzzz');
  assert.equal(meta.title, '带分隔线的正文');
  assert.equal(meta.rev, 2);
  // the fake block inside the body is left untouched
  assert.ok(body.includes('这是正文里的假 frontmatter'));
  assert.ok(body.includes('2026-12-19T10:05:00Z 追加的一条'));
  assert.equal(body.match(/^---$/gm).length, 3);
});

test('frontmatter: documents without frontmatter, CRLF files and empty bodies', () => {
  const plain = parseFrontmatter('# 只是正文\n\n没有 frontmatter');
  assert.equal(plain.hasFrontmatter, false);
  assert.deepEqual(plain.meta, {});
  assert.equal(plain.body, '# 只是正文\n\n没有 frontmatter');

  const crlf = parseFrontmatter('---\r\nid: 2026-12-19-aaaa\r\ntitle: "x"\r\n---\r\n\r\n正文\r\n');
  assert.equal(crlf.meta.id, '2026-12-19-aaaa');
  assert.equal(crlf.body, '正文');

  const empty = parseFrontmatter('---\nid: 2026-12-19-bbbb\ntitle: "空"\n---\n');
  assert.equal(empty.meta.id, '2026-12-19-bbbb');
  assert.equal(empty.body, '');
});

test('frontmatter: serializer quotes only what needs quoting', () => {
  const text = serializeFrontmatter({
    id: '2026-12-19-a1b2',
    title: '标题',
    tags: ['mir', 'plugin'],
    createdBy: 'user',
    createdAt: '2026-12-19T10:00:00Z',
    updatedAt: '2026-12-19T10:02:11Z',
    rev: 3,
    pinned: false,
    source: 'session:ce8071cf'
  });
  assert.equal(
    text,
    [
      '---',
      'id: 2026-12-19-a1b2',
      'title: "标题"',
      'tags: [mir, plugin]',
      'createdBy: user',
      'createdAt: 2026-12-19T10:00:00Z',
      'updatedAt: 2026-12-19T10:02:11Z',
      'rev: 3',
      'pinned: false',
      'source: session:ce8071cf',
      '---'
    ].join('\n')
  );
});

test('frontmatter: parse -> stringify round-trips through a file body with `---`', () => {
  const note = {
    id: '2026-12-19-a1b2',
    title: '带 "引号" 与 : 冒号的标题',
    tags: ['mir', 'weekly-note'],
    createdBy: 'mirai',
    createdAt: '2026-12-19T10:00:00Z',
    updatedAt: '2026-12-19T11:00:00Z',
    rev: 7,
    pinned: true,
    source: 'session:ce8071cf',
    body: '## 小标题\n\n段落\n\n---\n2026-12-19T11:00:00Z 追加'
  };
  const content = stringifyNote(note);
  const parsed = parseFrontmatter(content);
  assert.equal(parsed.meta.title, note.title);
  assert.deepEqual(parsed.meta.tags, note.tags);
  assert.equal(parsed.meta.rev, 7);
  assert.equal(parsed.meta.pinned, true);
  assert.equal(parsed.body, note.body);
  // and it is a fixed point
  assert.equal(stringifyNote({ ...parsed.meta, body: parsed.body }), content);
});

// ---------------------------------------------------------------- ids

test('note ids: YYYY-MM-DD-<4 chars>, unique, and ids are sanitized before hitting the fs', async () => {
  await withTempDir(async (dir) => {
    const store = makeStore(dir);
    const day = new Date('2026-12-19T08:00:00Z');
    const ids = new Set();
    for (let i = 0; i < 40; i += 1) {
      const id = await store.newId(day);
      assert.match(id, NOTE_ID_RE);
      assert.ok(id.startsWith('2026-12-19-'), id);
      assert.equal(id.length, '2026-12-19-'.length + 4);
      ids.add(id);
    }
    assert.equal(ids.size, 40, 'generated ids must be unique');

    assert.equal(isNoteId('2026-12-19-a1b2'), true);
    assert.equal(isNoteId('not-an-id'), false);
    assert.equal(sanitizeId('../../etc/passwd'), 'etc-passwd');
    assert.equal(sanitizeId('2026-12-19-A1B2'), '2026-12-19-a1b2');
  });
});

// ---------------------------------------------------------------- create / read

test('write(): creates a note file with frontmatter, mode 0600 and no temp leftovers', async () => {
  await withTempDir(async (dir) => {
    const now = clock();
    const store = makeStore(dir, { now });
    const res = await store.write({
      title: '第一条备忘',
      body: '正文内容',
      tags: [' mir ', 'MIR', 'plugin'],
      createdBy: 'user',
      source: 'session:ce8071cf'
    });
    assert.equal(res.conflict, false);
    assert.equal(res.note.rev, 1);
    assert.equal(res.note.createdBy, 'user');
    assert.deepEqual(res.note.tags, ['mir', 'plugin'], 'tags are trimmed and de-duplicated');
    assert.match(res.note.id, NOTE_ID_RE);

    const file = join(dir, 'vault', 'notes', `${res.note.id}.md`);
    assert.ok(existsSync(file));
    const raw = await readFile(file, 'utf-8');
    assert.ok(raw.startsWith('---\nid: '));
    assert.ok(raw.includes('title: "第一条备忘"'));
    assert.ok(raw.includes('tags: [mir, plugin]'));
    assert.ok(raw.includes('createdBy: user'));
    assert.ok(raw.includes('rev: 1'));
    assert.ok(raw.includes('source: session:ce8071cf'));
    assert.ok(raw.endsWith('正文内容\n'));

    const info = await stat(file);
    assert.equal(info.mode & 0o777, 0o600);

    const names = await readdir(join(dir, 'vault', 'notes'));
    assert.deepEqual(names, [`${res.note.id}.md`], 'no temp files left behind');

    const read = await store.readNote(res.note.id);
    assert.equal(read.title, '第一条备忘');
    assert.equal(read.body, '正文内容');
    assert.equal(read.rev, 1);
    assert.equal(read.createdAt, '2026-12-19T10:00:00.000Z');
  });
});

test('write(): rewriting needs a matching rev, otherwise conflict and nothing hits the disk', async () => {
  await withTempDir(async (dir) => {
    const now = clock();
    const store = makeStore(dir, { now });
    const created = await store.write({ title: '原标题', body: '原正文', createdBy: 'mirai' });
    const id = created.note.id;
    const file = join(dir, 'vault', 'notes', `${id}.md`);
    const before = await readFile(file, 'utf-8');
    const statBefore = await stat(file);

    // 1) no rev at all
    const noRev = await store.write({ id, title: '无 rev 改写' });
    assert.equal(noRev.conflict, true);
    assert.deepEqual(noRev.current, {
      id,
      rev: 1,
      title: '原标题',
      updatedAt: '2026-12-19T10:00:00.000Z'
    });

    // 2) stale rev (someone else already bumped it)
    const stale = await store.write({ id, rev: 99, title: '过期 rev 改写' });
    assert.equal(stale.conflict, true);
    assert.equal(stale.current.rev, 1);

    assert.equal(await readFile(file, 'utf-8'), before, 'conflicting writes must not touch the file');
    assert.equal((await stat(file)).mtimeMs, statBefore.mtimeMs);

    // 3) matching rev succeeds and bumps rev
    now.advance(60_000);
    const ok = await store.write({ id, rev: 1, title: '新标题', body: '新正文', tags: ['x'] });
    assert.equal(ok.conflict, false);
    assert.equal(ok.note.rev, 2);
    assert.equal(ok.note.updatedAt, '2026-12-19T10:01:00.000Z');
    const after = await store.readNote(id);
    assert.equal(after.title, '新标题');
    assert.equal(after.body, '新正文');
    assert.equal(after.createdAt, '2026-12-19T10:00:00.000Z');
    // a second writer holding the old rev now conflicts
    const late = await store.write({ id, rev: 1, title: '迟到的写入' });
    assert.equal(late.conflict, true);
    assert.equal(late.current.rev, 2);
  });
});

test('atomicWrite(): temp file in the same directory then rename, mode 0600', async () => {
  await withTempDir(async (dir) => {
    const target = join(dir, 'nested', 'note.md');
    await atomicWrite(target, 'first');
    assert.equal(await readFile(target, 'utf-8'), 'first');
    await atomicWrite(target, 'second');
    assert.equal(await readFile(target, 'utf-8'), 'second');
    assert.equal((await stat(target)).mode & 0o777, 0o600);
    assert.deepEqual(await readdir(join(dir, 'nested')), ['note.md']);

    // A file being written cannot be observed half-finished: the temp name is unique per call
    await Promise.all([atomicWrite(target, 'a'.repeat(2000)), atomicWrite(target, 'b'.repeat(2000))]);
    const final = await readFile(target, 'utf-8');
    assert.ok(final === 'a'.repeat(2000) || final === 'b'.repeat(2000));
    assert.deepEqual(await readdir(join(dir, 'nested')), ['note.md']);
  });
});

// ---------------------------------------------------------------- append

test('append(): adds a timestamped timeline entry without touching the frontmatter', async () => {
  await withTempDir(async (dir) => {
    const now = clock('2026-12-19T10:00:00Z');
    const store = makeStore(dir, { now });
    const created = await store.write({ title: '当天笔记', body: '开头一段', createdBy: 'user' });
    const id = created.note.id;

    now.advance(61_000);
    const first = await store.append({ id, text: '第一条结论' });
    assert.equal(first.appendedAt, '2026-12-19T10:01:01.000Z');
    assert.equal(first.note.rev, 2);

    now.advance(61_000);
    await store.append({ id, text: '第二条结论' });

    const raw = await readFile(join(dir, 'vault', 'notes', `${id}.md`), 'utf-8');
    const expectation = [
      '开头一段',
      '',
      '---',
      '2026-12-19T10:01:01.000Z 第一条结论',
      '',
      '---',
      '2026-12-19T10:02:02.000Z 第二条结论'
    ].join('\n');
    assert.ok(raw.includes(expectation), raw);

    const note = await store.readNote(id);
    assert.equal(note.rev, 3);
    assert.equal(note.createdBy, 'user', 'append must not change authorship');
    assert.equal(note.title, '当天笔记');
    assert.equal(note.createdAt, '2026-12-19T10:00:00.000Z');
    assert.equal(note.updatedAt, '2026-12-19T10:02:02.000Z');
    assert.equal(note.body, expectation);

    await assert.rejects(() => store.append({ id, text: '   ' }), /追加内容不能为空/);
    await assert.rejects(() => store.append({ id: '2026-01-01-zzzz', text: 'x' }), /笔记不存在/);
  });
});

// ---------------------------------------------------------------- delete / restore

test('delete() moves the note to .trash (soft delete) and restore() brings it back', async () => {
  await withTempDir(async (dir) => {
    const now = clock();
    const store = makeStore(dir, { now });
    const created = await store.write({ title: '待删除', body: '内容', createdBy: 'user' });
    const id = created.note.id;
    const original = await readFile(join(dir, 'vault', 'notes', `${id}.md`), 'utf-8');

    const res = await store.remove(id);
    assert.deepEqual(res, { id, deleted: true, trashFile: `${id}.md` });
    assert.equal(existsSync(join(dir, 'vault', 'notes', `${id}.md`)), false);
    assert.equal(await readFile(join(dir, 'vault', '.trash', `${id}.md`), 'utf-8'), original);

    const listed = await store.list();
    assert.equal(listed.total, 0, 'deleted notes leave the index');

    const trash = await store.listTrash();
    assert.equal(trash.length, 1);
    assert.equal(trash[0].id, id);
    assert.equal(trash[0].title, '待删除');
    assert.ok(Date.parse(trash[0].deletedAt) > 0);

    await store.restore(id);
    assert.ok(existsSync(join(dir, 'vault', 'notes', `${id}.md`)));
    assert.equal(existsSync(join(dir, 'vault', '.trash', `${id}.md`)), false);
    assert.equal((await store.list()).total, 1);
    assert.equal((await store.readNote(id)).title, '待删除');

    await assert.rejects(() => store.remove('2026-01-01-nope'), /笔记不存在/);
    await assert.rejects(() => store.restore('2026-01-01-nope'), /回收站里没有/);
  });
});

// ---------------------------------------------------------------- index

test('index.json is a rebuildable cache, not the truth source', async () => {
  await withTempDir(async (dir) => {
    const now = clock();
    const store = makeStore(dir, { now });
    const a = await store.write({ title: 'A', body: 'aaa', createdBy: 'user' });
    now.advance(1000);
    const b = await store.write({ title: 'B', body: 'bbb', createdBy: 'mirai' });

    const indexPath = join(dir, 'vault', '.meta', 'index.json');
    const index = JSON.parse(await readFile(indexPath, 'utf-8'));
    assert.equal(index.version, 1);
    assert.equal(index.count, 2);
    assert.deepEqual(index.notes.map((n) => n.id).sort(), [a.note.id, b.note.id].sort());
    assert.equal(index.notes.find((n) => n.id === b.note.id).excerpt, 'bbb');
    assert.deepEqual(
      (await store.list()).notes.map((n) => n.title),
      ['B', 'A'],
      'listing is sorted by updatedAt, not by file order'
    );

    // 1) index deleted -> rebuilt by scanning notes/
    await unlink(indexPath);
    const afterDelete = await store.list();
    assert.equal(afterDelete.total, 2);
    assert.ok(existsSync(indexPath));
    assert.equal(JSON.parse(await readFile(indexPath, 'utf-8')).count, 2);

    // 2) index corrupted -> rebuilt
    await writeFile(indexPath, '{ this is not json');
    const afterCorrupt = await store.list();
    assert.equal(afterCorrupt.total, 2);
    assert.deepEqual(
      afterCorrupt.notes.map((n) => n.id),
      [b.note.id, a.note.id]
    );

    // 3) a note file dropped in by hand (no index update) is picked up
    await writeFile(
      join(dir, 'vault', 'notes', '2026-12-18-manu.md'),
      '---\nid: 2026-12-18-manu\ntitle: "手工放进来的"\ncreatedBy: mirai\ncreatedAt: 2026-12-18T09:00:00Z\nupdatedAt: 2026-12-18T09:00:00Z\nrev: 1\npinned: false\n---\n\n手写内容\n'
    );
    const afterManual = await store.list();
    assert.equal(afterManual.total, 3);
    assert.ok(afterManual.notes.some((n) => n.id === '2026-12-18-manu' && n.title === '手工放进来的'));

    // 4) explicit rebuild is deterministic
    const rebuilt = await store.rebuildIndex();
    assert.equal(rebuilt.count, 3);
  });
});

test('list(): tag / createdBy / since filters, ordering and pagination', async () => {
  await withTempDir(async (dir) => {
    const now = clock('2026-12-01T00:00:00Z');
    const store = makeStore(dir, { now });
    const first = await store.write({ title: 'user-1', tags: ['work'], createdBy: 'user' });
    now.advance(24 * 3600 * 1000);
    const second = await store.write({ title: 'mirai-1', tags: ['work', 'mir'], createdBy: 'mirai' });
    now.advance(24 * 3600 * 1000);
    await store.write({ title: 'user-2', tags: ['home'], createdBy: 'user' });

    const all = await store.list();
    assert.deepEqual(
      all.notes.map((n) => n.title),
      ['user-2', 'mirai-1', 'user-1']
    );

    const byUser = await store.list({ createdBy: 'user' });
    assert.deepEqual(
      byUser.notes.map((n) => n.title),
      ['user-2', 'user-1']
    );

    const byTag = await store.list({ tag: 'WORK' });
    assert.deepEqual(
      byTag.notes.map((n) => n.title),
      ['mirai-1', 'user-1']
    );

    const since = await store.list({ since: '2026-12-02T00:00:00Z' });
    assert.deepEqual(
      since.notes.map((n) => n.title),
      ['user-2', 'mirai-1']
    );

    const paged = await store.list({ limit: 1, offset: 1 });
    assert.equal(paged.total, 3);
    assert.deepEqual(
      paged.notes.map((n) => n.id),
      [second.note.id]
    );

    const combined = await store.list({ createdBy: 'user', tag: 'work' });
    assert.deepEqual(
      combined.notes.map((n) => n.id),
      [first.note.id]
    );

    const tagCounts = await store.tagCounts();
    assert.deepEqual(tagCounts[0], { tag: 'work', count: 2 });
  });
});

// ---------------------------------------------------------------- search

test('search(): vault hits rank title/tag matches above body matches, with snippets', async () => {
  await withTempDir(async (dir) => {
    const now = clock();
    const store = makeStore(dir);
    const titleHit = await store.write({ title: 'MIR 插件发布流程', body: '无关内容', createdBy: 'user' });
    now.advance(1000);
    const tagHit = await store.write({ title: '别的标题', body: '无关', tags: ['mir'], createdBy: 'mirai' });
    now.advance(1000);
    const bodyHit = await store.write({ title: '完全无关', body: '这里提到 mir 一次', createdBy: 'user' });

    const res = await store.search({ query: 'mir' });
    assert.equal(res.vaultHits, 3);
    assert.equal(res.clipHits, 0);
    assert.equal(res.results[0].id, titleHit.note.id);
    assert.equal(res.results[0].source, 'vault');
    assert.equal(res.results[1].id, tagHit.note.id);
    assert.equal(res.results[2].id, bodyHit.note.id);
    assert.ok(res.results[2].snippet.includes('mir'));

    const limited = await store.search({ query: 'mir', limit: 1 });
    assert.equal(limited.results.length, 1);
    assert.equal(limited.total, 3);

    const empty = await store.search({ query: '  ' });
    assert.deepEqual(empty.results, []);
    const none = await store.search({ query: '根本不存在' });
    assert.equal(none.vaultHits, 0);
  });
});

test('search(): also scans the clip directory (read-only) and marks hits as source "clip"', async () => {
  await withTempDir(async (dir) => {
    const clipsDir = join(dir, 'clips');
    await mkdir(clipsDir, { recursive: true });
    const clipFile = join(clipsDir, '2026-12-18-article.md');
    const clipRaw = `---
title: "如何设计插件市场"
url: "https://example.com/plugin-market"
clippedAt: "2026-12-18T12:00:00Z"
source: "clip"
---

插件市场需要一个远程索引，MIR 的 market 就是这样做的。
`;
    await writeFile(clipFile, clipRaw);

    const store = makeStore(dir, { clipsDir });
    const vaultNote = await store.write({ title: '插件市场想法', body: 'market 相关记录', createdBy: 'user' });

    const res = await store.search({ query: 'market' });
    assert.equal(res.vaultHits, 1);
    assert.equal(res.clipHits, 1);
    const clipHit = res.results.find((r) => r.source === 'clip');
    assert.ok(clipHit, 'clip hit must be present');
    assert.equal(clipHit.title, '如何设计插件市场');
    assert.equal(clipHit.url, 'https://example.com/plugin-market');
    assert.equal(clipHit.file, '2026-12-18-article.md');
    assert.ok(clipHit.snippet.length > 0);
    assert.ok(res.results.some((r) => r.source === 'vault' && r.id === vaultNote.note.id));

    // title hit outranks body-only hit across both sources
    const titleRes = await store.search({ query: '设计插件' });
    assert.equal(titleRes.results[0].source, 'clip');

    // clips stay read-only: unchanged file, and they are not deletable through the vault API
    assert.equal(await readFile(clipFile, 'utf-8'), clipRaw);
    await assert.rejects(() => store.remove('2026-12-18-article'), /笔记不存在/);
    await assert.rejects(() => store.readNote('2026-12-18-article'), /笔记不存在/);
  });
});

test('paths: MIR_NOTE_DATA_DIR / MIR_CLIP_DIR override the defaults', async () => {
  await withTempDir(async (dir) => {
    const home = join(dir, 'home');
    // no env -> canonical ~/.mir/mir-note + ~/.mir/clips
    assert.equal(resolveNoteDataDir({ env: {}, home }), join(home, '.mir', 'mir-note'));
    assert.equal(resolveClipsDir({ env: {}, home }), join(home, '.mir', 'clips'));

    // uninitialized env dir still resolves to the canonical vault
    const envDir = join(dir, 'plugin-data');
    assert.equal(resolveNoteDataDir({ env: { MIR_NOTE_DATA_DIR: envDir }, home }), join(home, '.mir', 'mir-note'));

    // an already-initialized env vault is respected
    await mkdir(join(envDir, 'notes'), { recursive: true });
    assert.equal(resolveNoteDataDir({ env: { MIR_NOTE_DATA_DIR: envDir }, home }), envDir);

    // once the canonical vault exists it wins again (single human-readable vault)
    await mkdir(join(home, '.mir', 'mir-note', 'notes'), { recursive: true });
    assert.equal(resolveNoteDataDir({ env: { MIR_NOTE_DATA_DIR: envDir }, home }), join(home, '.mir', 'mir-note'));

    // clips dir honours MIR_CLIP_DIR and expands ~
    assert.equal(resolveClipsDir({ env: { MIR_CLIP_DIR: join(dir, 'my-clips') }, home }), join(dir, 'my-clips'));
    assert.equal(resolveClipsDir({ env: { MIR_CLIP_DIR: '~/clips' }, home }), join(home, 'clips'));
  });
});

test('store exposes the clip directory end to end through env-style wiring', async () => {
  await withTempDir(async (dir) => {
    const clipsDir = join(dir, 'clips');
    await mkdir(clipsDir, { recursive: true });
    await writeFile(
      join(clipsDir, '2026-12-18-scratch.md'),
      '---\ntitle: "剪藏速记"\nurl: "https://example.com/x"\nclippedAt: "2026-12-18T08:00:00Z"\n---\n\n这里写了 zettelkasten 方法。\n'
    );
    const store = new NoteStore({ dataDir: join(dir, 'vault'), clipsDir });
    const res = await store.search({ query: 'zettelkasten' });
    assert.equal(res.clipHits, 1);
    assert.equal(res.results[0].source, 'clip');
    assert.equal(res.results[0].id, '2026-12-18-scratch');
  });
});

// ---------------------------------------------------------------- tools

test('tools: the six MCP tools work against the vault', async () => {
  await withTempDir(async (dir) => {
    const now = clock();
    const store = makeStore(dir, { now });
    const tools = buildNoteTools({ store });
    assert.deepEqual(Object.keys(tools).sort(), [
      'note_append',
      'note_delete',
      'note_list',
      'note_read',
      'note_search',
      'note_write'
    ]);

    const created = await tools.note_write({ title: '会话结论', body: '先做 A', tags: ['mir'] });
    assert.equal(created.ok, true);
    assert.equal(created.note.createdBy, 'mirai');
    assert.equal(created.note.rev, 1);
    const id = created.note.id;

    const read = await tools.note_read({ id });
    assert.equal(read.note.body, '先做 A');
    assert.ok(read.note.raw.includes(`id: ${id}`));

    now.advance(5000);
    const appended = await tools.note_append({ id, text: '补充：A 已经上线' });
    assert.equal(appended.ok, true);
    assert.equal(appended.note.rev, 2);
    assert.equal(appended.appendedAt, '2026-12-19T10:00:05.000Z');

    const listed = await tools.note_list({ createdBy: 'mirai' });
    assert.equal(listed.count, 1);
    assert.equal(listed.notes[0].rev, 2);
    assert.ok(listed.notes[0].excerpt.includes('先做 A'));

    const conflict = await tools.note_write({ id, title: '覆盖', rev: 1 });
    assert.equal(conflict.ok, false);
    assert.equal(conflict.conflict, true);
    assert.equal(conflict.current.rev, 2);

    const forced = await tools.note_write({ id, title: '覆盖', rev: 2, body: '整体改写' });
    assert.equal(forced.ok, true);
    assert.equal(forced.note.rev, 3);

    const found = await tools.note_search({ query: '整体改写' });
    assert.equal(found.vaultHits, 1);
    assert.equal(found.results[0].id, id);

    const deleted = await tools.note_delete({ id });
    assert.equal(deleted.ok, true);
    assert.equal((await tools.note_list({})).count, 0);

    await assert.rejects(() => tools.note_write({ body: '没有标题' }), /需要 title/);
    await assert.rejects(() => tools.note_read({}), /需要 id/);
  });
});

// ---------------------------------------------------------------- redact

test('secrets are scrubbed before they reach the disk', async () => {
  await withTempDir(async (dir) => {
    const store = makeStore(dir);
    const apiKey = `sk-${'A'.repeat(24)}`;
    const bearer = `Bear${'er'} ${'B'.repeat(24)}`;
    const ghToken = `gh${'p'}_${'C'.repeat(24)}`;
    const res = await store.write({
      title: '配置备忘',
      body: `api_key=${'E'.repeat(12)}\n${apiKey}\n${bearer}\n${ghToken}\n普通正文`,
      createdBy: 'user'
    });
    assert.equal(res.redacted, true);
    const raw = await readFile(join(dir, 'vault', 'notes', `${res.note.id}.md`), 'utf-8');
    assert.ok(!raw.includes(apiKey));
    assert.ok(!raw.includes('B'.repeat(24)));
    assert.ok(!raw.includes('C'.repeat(24)));
    assert.ok(raw.includes('***REDACTED***'));
    assert.ok(raw.includes('普通正文'));

    assert.deepEqual(scrubSecrets('nothing to see here'), { text: 'nothing to see here', redacted: false });
    const tagged = scrubTags(['mir', `sk-${'D'.repeat(24)}`]);
    assert.deepEqual(tagged.tags, ['mir']);
    assert.equal(tagged.redacted, true);
  });
});

// ---------------------------------------------------------------- markdown

test('mockdown: renders the basics and escapes everything dangerous', () => {
  const html = renderMarkdown(
    ['# 标题', '', '段落 **粗体** 与 *斜体* 与 `code` 与 ~~删除~~', '', '- 甲', '- 乙', '', '1. one', '2. two', '', '> 引用', '', '```', '<b>raw</b>', '```', '', '---', '', '[链接](https://example.com/a)', '[坏链接](javascript:alert(1))', '', '<script>alert(1)</script>'].join('\n')
  );
  assert.ok(html.includes('<h1>标题</h1>'));
  assert.ok(html.includes('<strong>粗体</strong>'));
  assert.ok(html.includes('<em>斜体</em>'));
  assert.ok(html.includes('<code>code</code>'));
  assert.ok(html.includes('<del>删除</del>'));
  assert.ok(html.includes('<ul><li>甲</li><li>乙</li></ul>'));
  assert.ok(html.includes('<ol><li>one</li><li>two</li></ol>'));
  assert.ok(html.includes('<blockquote><p>引用</p></blockquote>'));
  assert.ok(html.includes('<pre><code>&lt;b&gt;raw&lt;/b&gt;</code></pre>'));
  assert.ok(html.includes('<hr />'));
  assert.ok(html.includes('<a href="https://example.com/a" target="_blank" rel="noreferrer noopener">链接</a>'));
  assert.ok(!html.includes('href="javascript'));
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
});
