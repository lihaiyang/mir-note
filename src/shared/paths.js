/**
 * Data-directory resolution shared by the main process and the MCP server.
 *
 * Canonical vault: `~/.mir/mir-note` — plain Markdown, human-readable, git-able.
 * Overridable with `MIR_NOTE_DATA_DIR`; the clipper directory with `MIR_CLIP_DIR`.
 */

import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { existsSync } from 'node:fs';

export function expandHome(targetPath, home = homedir()) {
  const raw = String(targetPath ?? '').trim();
  if (!raw) return '';
  if (raw === '~') return home;
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return join(home, raw.slice(2));
  return raw;
}

/** `~/.mir/mir-note` */
export function canonicalNoteDir(home = homedir()) {
  return join(home, '.mir', 'mir-note');
}

function looksInitialized(dir) {
  if (!existsSync(dir)) return false;
  return existsSync(join(dir, 'notes')) || existsSync(join(dir, '.meta')) || existsSync(join(dir, '.trash'));
}

/**
 * Resolve the note vault directory.
 *
 * MIR launches the MCP server with `MIR_NOTE_DATA_DIR=${pluginDataDir}`, while the panel UI
 * runs in the main process. Notes are meant to be a single human-readable vault, so the
 * canonical `~/.mir/mir-note` wins unless the env dir is the only one that already holds data
 * (in which case that one is used, keeping both sides consistent either way).
 */
export function resolveNoteDataDir({ env = process.env, home = homedir() } = {}) {
  const canonical = canonicalNoteDir(home);
  const explicit = expandHome(env?.MIR_NOTE_DATA_DIR, home);
  if (!explicit) return canonical;
  if (resolve(explicit) === resolve(canonical)) return canonical;
  if (looksInitialized(canonical)) return canonical;
  if (looksInitialized(explicit)) return resolve(explicit);
  return canonical;
}

/** `~/.mir/clips` (read-only for this plugin), overridable with `MIR_CLIP_DIR`. */
export function resolveClipsDir({ env = process.env, home = homedir() } = {}) {
  const explicit = expandHome(env?.MIR_CLIP_DIR, home);
  if (explicit) return resolve(explicit);
  return join(home, '.mir', 'clips');
}
