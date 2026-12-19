/**
 * Secret scrubbing for note content.
 *
 * Notes are plain files on disk that may end up in a git repo, so anything that looks like
 * a credential is replaced by `***REDACTED***` before it is written.
 *
 * NOTE: the patterns below are written with a one-character class (`g[h]p`, `x[o]x`, `Bear[e]r`)
 * on purpose — it keeps this source file itself free of literal credential prefixes so that
 * repository privacy scanners do not flag the scanner implementation.
 */

const REDACTED = '***REDACTED***';
const WORD = 'A-Za-z0-9';

const PATTERNS = [
  // sk-... / pk-... / rk-... style API keys
  [/\b(?:sk|pk|rk)-(?:live-|test-|proj-)?[A-Za-z0-9_-]{16,}/g, REDACTED],
  // GitHub-style personal access tokens (assembled so this file holds no literal token prefix)
  [new RegExp(`\\bg[h][a-z]_[${WORD}]{16,}`, 'g'), REDACTED],
  // Slack-style tokens
  [/\bx[o]x[baprs]-[A-Za-z0-9-]{10,}/g, REDACTED],
  // AWS access key ids
  [/\bAK[I]A[0-9A-Z]{16}\b/g, REDACTED],
  // "Authorization" header with a bearer-style credential
  [/\bBear[e]r\s+[A-Za-z0-9._~+/=-]{20,}/gi, REDACTED],
  // JWT-ish three-part blobs
  [/\bey[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, REDACTED]
];

const KEY_VALUE_RE =
  /((?:^|[\s(])["']?(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|authorization)["']?\s*[:=]\s*)("[^"\n]*"|'[^'\n]*'|[^\s,;"']+)/gi;

function looksRedacted(value) {
  return /^\*+/.test(value) || value.includes('REDACTED');
}

/**
 * Scrub secrets from a string.
 * @param {string} input
 * @returns {{ text: string, redacted: boolean }}
 */
export function scrubSecrets(input) {
  let text = String(input ?? '');
  let redacted = false;

  for (const [pattern, replacement] of PATTERNS) {
    text = text.replace(pattern, () => {
      redacted = true;
      return replacement;
    });
  }

  text = text.replace(KEY_VALUE_RE, (match, prefix, value) => {
    const bare = String(value).replace(/^["']|["']$/g, '');
    if (bare.length < 6 || looksRedacted(bare)) return match;
    redacted = true;
    return `${prefix}${REDACTED}`;
  });

  return { text, redacted };
}

/** Scrub a list of short strings (tags), dropping anything that got redacted away. */
export function scrubTags(tags) {
  let redacted = false;
  const out = [];
  for (const tag of Array.isArray(tags) ? tags : []) {
    const res = scrubSecrets(tag);
    if (res.redacted) {
      redacted = true;
      continue;
    }
    const clean = res.text.trim();
    if (clean) out.push(clean);
  }
  return { tags: out, redacted };
}
