// Parse and write YAML frontmatter, as used by SKILL.md, agent and command files.

import YAML from 'yaml';

const FENCE = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/**
 * Split a Markdown file into frontmatter and body.
 * Returns { data, body, error }. Broken YAML gives data = {} and an error
 * message, so one bad file does not stop discovery.
 */
export function parseFrontmatter(text) {
  const src = text ?? '';
  const m = src.match(FENCE);
  if (!m) return { data: {}, body: src, error: null, hasFrontmatter: false };
  let data = {};
  let error = null;
  try {
    data = YAML.parse(m[1]) ?? {};
    if (typeof data !== 'object' || Array.isArray(data)) {
      data = {};
      error = 'Frontmatter is not a key/value map';
    }
  } catch (e) {
    error = e.message.split('\n')[0];
  }
  return { data, body: src.slice(m[0].length), error, hasFrontmatter: true };
}

/** Build a Markdown file from a frontmatter object and a body. */
export function buildFrontmatterFile(data, body) {
  const clean = Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined && v !== ''));
  const yaml = YAML.stringify(clean, { lineWidth: 0 }).trimEnd();
  const text = body ?? '';
  return `---\n${yaml}\n---\n\n${text.replace(/^\s+/, '')}${text.endsWith('\n') ? '' : '\n'}`;
}
