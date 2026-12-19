/**
 * Minimal frontmatter parser / serializer (no external dependency).
 *
 * Rules that keep the vault human-readable AND machine-safe:
 *  - Only the block delimited by `---` at the very BEGINNING of the file is frontmatter.
 *    The closing delimiter is the first `---` line after line 0, so a `---` inside the
 *    body (a horizontal rule, another note pasted in, ...) can never break parsing.
 *  - Values are written bare when that is unambiguous (`rev: 3`, `tags: [mir, plugin]`,
 *    `createdAt: 2026-12-19T10:00:00Z`), otherwise JSON-quoted (`title: "标题"`).
 *  - Supported value shapes: string, number, boolean, null, string[] (flow or block list).
 */

/** Keys written in this order; unknown keys are appended after them. */
export const KEY_ORDER = [
  'id',
  'title',
  'tags',
  'createdBy',
  'createdAt',
  'updatedAt',
  'rev',
  'pinned',
  'source'
];

const BARE_RE = /^[A-Za-z0-9_][A-Za-z0-9._:/@+-]*$/;
const RESERVED = new Set(['true', 'false', 'null', 'yes', 'no', 'on', 'off', '~']);

function parseScalar(token) {
  const t = String(token ?? '').trim();
  if (t === '') return '';
  if (t.startsWith('"')) {
    try {
      return JSON.parse(t);
    } catch {
      return t.replace(/^"+|"+$/g, '');
    }
  }
  if (t.startsWith("'")) return t.slice(1, -1).replace(/''/g, "'");
  if (t === 'true') return true;
  if (t === 'false') return false;
  if (t === 'null' || t === '~') return null;
  if (/^-?\d+$/.test(t)) return Number(t);
  if (/^-?\d*\.\d+$/.test(t)) return Number(t);
  return t;
}

/** Split `a, "b, c", d` on commas that are outside quotes. */
function splitFlow(body) {
  const parts = [];
  let cur = '';
  let quote = '';
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (quote) {
      cur += ch;
      if (ch === quote && body[i - 1] !== '\\') quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === ',') {
      parts.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim() !== '') parts.push(cur);
  return parts.map((p) => p.trim()).filter((p) => p !== '');
}

function parseValue(text) {
  const s = String(text ?? '').trim();
  if (s.startsWith('[') && s.endsWith(']')) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    return splitFlow(inner).map((item) => parseScalar(item));
  }
  return parseScalar(s);
}

function parseMetaLines(lines) {
  const meta = {};
  let listKey = null;
  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+$/, '');
    if (!line.trim() || line.trim().startsWith('#')) continue;
    // block sequence item: "  - value"
    const seq = /^\s+-\s*(.*)$/.exec(line);
    if (seq && listKey) {
      meta[listKey].push(parseScalar(seq[1]));
      continue;
    }
    listKey = null;
    const kv = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1];
    const rest = kv[2];
    if (rest.trim() === '') {
      // could be a block sequence ("tags:\n  - a") — decide when we see the next line
      meta[key] = [];
      listKey = key;
      continue;
    }
    meta[key] = parseValue(rest);
  }
  // keys that stayed empty arrays without sequence items become empty arrays anyway
  return meta;
}

/**
 * Parse a Markdown document that may start with a `---` frontmatter block.
 * @returns {{ meta: Record<string, unknown>, body: string, hasFrontmatter: boolean }}
 */
export function parseFrontmatter(raw) {
  const text = String(raw ?? '');
  if (!text.startsWith('---')) return { meta: {}, body: text, hasFrontmatter: false };
  const lines = text.split(/\r?\n/);
  if (lines[0].trim() !== '---') return { meta: {}, body: text, hasFrontmatter: false };
  let end = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === '---') {
      end = i;
      break;
    }
  }
  if (end === -1) return { meta: {}, body: text, hasFrontmatter: false };
  const meta = parseMetaLines(lines.slice(1, end));
  const bodyLines = lines.slice(end + 1);
  if (bodyLines.length && bodyLines[0].trim() === '') bodyLines.shift();
  // the file ends with a newline that belongs to the file, not to the body
  return { meta, body: bodyLines.join('\n').replace(/\n+$/, ''), hasFrontmatter: true };
}

function isBareSafe(value) {
  if (!BARE_RE.test(value)) return false;
  if (RESERVED.has(value.toLowerCase())) return false;
  return true;
}

export function formatScalar(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '0';
  const s = String(value);
  if (s === '') return '""';
  if (isBareSafe(s)) return s;
  return JSON.stringify(s);
}

export function serializeFrontmatter(meta = {}) {
  const known = KEY_ORDER.filter((k) => meta[k] !== undefined);
  const extra = Object.keys(meta).filter((k) => !KEY_ORDER.includes(k) && meta[k] !== undefined);
  const lines = ['---'];
  for (const key of [...known, ...extra]) {
    const value = meta[key];
    if (Array.isArray(value)) {
      lines.push(`${key}: [${value.map((item) => formatScalar(item)).join(', ')}]`);
      continue;
    }
    if (value === undefined) continue;
    lines.push(`${key}: ${formatScalar(value)}`);
  }
  lines.push('---');
  return lines.join('\n');
}

/** Normalize a body: no trailing whitespace, no leading blank lines. */
export function normalizeBody(body) {
  return String(body ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/^\n+/, '')
    .replace(/\s+$/, '');
}

/** Serialize a note ({...frontmatter fields, body}) back into file content. */
export function stringifyNote(note = {}) {
  const meta = {};
  for (const key of KEY_ORDER) {
    if (note[key] !== undefined && note[key] !== '') meta[key] = note[key];
  }
  const body = normalizeBody(note.body);
  const frontmatter = serializeFrontmatter(meta);
  return body ? `${frontmatter}\n\n${body}\n` : `${frontmatter}\n`;
}
