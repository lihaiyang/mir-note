/**
 * Read-only access to the web-clipper output directory (default `~/.mir/clips`).
 *
 * The note vault never writes here — clips belong to the clipper plugin. mir-note only
 * scans them so `note_search` can find a clipped article without the clipper knowing
 * anything about notes.
 */

import { join } from 'node:path';
import { readdir, readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { parseFrontmatter } from './frontmatter.js';

const MAX_CLIP_FILES = 800;

function collapse(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

function toText(value) {
  if (value === null || value === undefined) return '';
  return typeof value === 'string' ? value : String(value);
}

function toTags(value) {
  if (Array.isArray(value)) return value.map((v) => toText(v).trim()).filter(Boolean);
  if (typeof value === 'string' && value.trim()) {
    return value
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean);
  }
  return [];
}

function stripMarkdown(text) {
  return collapse(
    String(text ?? '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/`([^`]*)`/g, '$1')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/^[>#\-*+\s]+/gm, ' ')
      .replace(/[*_~]/g, '')
  );
}

/** Snippet around the first occurrence of `needle`, falling back to the clip excerpt. */
export function snippetOf(text, needle, maxLength = 120) {
  const flat = stripMarkdown(text);
  if (!needle) return flat.slice(0, maxLength);
  const idx = flat.toLowerCase().indexOf(needle.toLowerCase());
  if (idx < 0) return flat.slice(0, maxLength);
  const start = Math.max(0, idx - 40);
  const slice = flat.slice(start, start + maxLength);
  return `${start > 0 ? '…' : ''}${slice}${start + maxLength < flat.length ? '…' : ''}`;
}

/** Parse one clip file into a compact record. */
export function parseClip(raw, file) {
  const { meta, body } = parseFrontmatter(raw);
  return {
    id: String(file || '').replace(/\.md$/i, ''),
    file: String(file || ''),
    title: toText(meta.title) || String(file || '').replace(/\.md$/i, ''),
    url: toText(meta.url),
    clippedAt: toText(meta.clippedAt),
    source: toText(meta.source) || 'clip',
    tags: toTags(meta.tags),
    body
  };
}

/** Newest-first list of clip records in `dir`; missing dir yields an empty list. */
export async function scanClips({ dir, limit = MAX_CLIP_FILES } = {}) {
  if (!dir || !existsSync(dir)) return [];
  let names = [];
  try {
    names = (await readdir(dir)).filter((name) => name.toLowerCase().endsWith('.md'));
  } catch {
    return [];
  }
  const stamped = [];
  for (const name of names) {
    try {
      const info = await stat(join(dir, name));
      if (info.isFile()) stamped.push({ name, mtimeMs: info.mtimeMs });
    } catch {
      // ignore files that vanished mid-scan
    }
  }
  stamped.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const clips = [];
  for (const item of stamped.slice(0, limit)) {
    try {
      const raw = await readFile(join(dir, item.name), 'utf-8');
      clips.push(parseClip(raw, item.name));
    } catch {
      // skip unreadable clip
    }
  }
  return clips;
}

/** Substring search across clip title / tags / body. */
export async function searchClips({ dir, query, limit = 10 } = {}) {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return [];
  const clips = await scanClips({ dir });
  const hits = [];
  for (const clip of clips) {
    let score = 0;
    if (clip.title.toLowerCase().includes(q)) score += 100;
    if (clip.tags.some((tag) => tag.toLowerCase().includes(q))) score += 50;
    if (clip.url.toLowerCase().includes(q)) score += 20;
    if (clip.body.toLowerCase().includes(q)) score += 10;
    if (score <= 0) continue;
    hits.push({
      source: 'clip',
      id: clip.id,
      file: clip.file,
      title: clip.title,
      url: clip.url,
      tags: clip.tags,
      clippedAt: clip.clippedAt,
      snippet: snippetOf(clip.body, q),
      score
    });
  }
  hits.sort((a, b) => b.score - a.score || String(b.clippedAt).localeCompare(String(a.clippedAt)));
  return hits.slice(0, Math.max(1, Number(limit) || 10));
}
