// Markdown preview. Raw HTML in the source is shown as text, not rendered,
// because a CLAUDE.md may come from a repo you cloned and don't control.

import { marked } from '/vendor/marked.js';

const escape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

marked.use({
  gfm: true,
  breaks: false,
  renderer: {
    html(token) {
      return escape(typeof token === 'string' ? token : token.text);
    },
  },
});

/** Strip YAML frontmatter, then render. */
export function renderMarkdown(text) {
  const body = String(text ?? '').replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n/, (fm) => `\`\`\`yaml\n${fm.replace(/^---\r?\n|---[ \t]*\r?\n$/g, '')}\`\`\`\n\n`);
  return marked.parse(body);
}
