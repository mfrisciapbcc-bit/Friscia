/**
 * A small, safe reader for the formatting the assistant uses in its answers: paragraphs, bold,
 * italics, bulleted and numbered lists, simple tables, inline code and links. It turns text into a
 * tree of plain objects; the panel draws that tree with ordinary React elements, so nothing the
 * model writes is ever treated as HTML. Anything it does not recognise stays as the text it was,
 * which also makes half-arrived formatting look fine while an answer is still streaming.
 */

export type Inline =
  | { t: 'text'; text: string }
  | { t: 'bold'; kids: Inline[] }
  | { t: 'em'; kids: Inline[] }
  | { t: 'code'; text: string }
  /** `to` is a path inside the app (opened with the router); `href` is an outside web address. */
  | { t: 'link'; kids: Inline[]; to?: string; href?: string };

export interface ListItem {
  kids: Inline[];
  sub?: Block;
}

export type Block =
  | { t: 'p'; kids: Inline[] }
  | { t: 'heading'; kids: Inline[] }
  | { t: 'list'; ordered: boolean; start: number; items: ListItem[] }
  | { t: 'table'; head: Inline[][]; rows: Inline[][][] }
  | { t: 'pre'; text: string };

/** Where a link may go. Only pages of this app and ordinary web addresses are ever made clickable. */
export function linkTarget(raw: string): { to?: string; href?: string } | null {
  const href = raw.trim();
  if (/^#\//.test(href)) return { to: href.slice(1) };
  if (/^\/(?!\/)/.test(href)) return { to: href };
  if (/^https?:\/\/[^\s]+$/i.test(href)) return { href };
  return null;
}

// No look-behind in these patterns: older iPhones cannot read a pattern that uses it.
const INLINE = /(`+)([^`]+?)\1|\*\*(\S(?:[\s\S]*?\S)?)\*\*|\*([^\s*](?:[^*]*?[^\s*])?)\*|\[([^\]\n]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)|(https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"])/g;

export function parseInline(src: string): Inline[] {
  const out: Inline[] = [];
  const text = (s: string) => {
    if (!s) return;
    const last = out[out.length - 1];
    if (last && last.t === 'text') last.text += s;
    else out.push({ t: 'text', text: s });
  };
  let at = 0;
  INLINE.lastIndex = 0;
  for (let m = INLINE.exec(src); m; m = INLINE.exec(src)) {
    text(src.slice(at, m.index));
    at = m.index + m[0].length;
    if (m[2] !== undefined) out.push({ t: 'code', text: m[2] });
    else if (m[3] !== undefined) out.push({ t: 'bold', kids: parseInlineNested(m[3]) });
    else if (m[4] !== undefined) out.push({ t: 'em', kids: parseInlineNested(m[4]) });
    else if (m[5] !== undefined) {
      const target = linkTarget(m[6]);
      const kids = parseInlineNested(m[5]);
      // A link that goes anywhere else (javascript:, data:, mailto: and so on) is shown as its words only.
      if (target) out.push({ t: 'link', kids, ...target });
      else {
        for (const k of kids) {
          if (k.t === 'text') text(k.text);
          else out.push(k);
        }
      }
    } else if (m[7] !== undefined) out.push({ t: 'link', kids: [{ t: 'text', text: m[7] }], href: m[7] });
  }
  text(src.slice(at));
  return out;
}

function parseInlineNested(src: string): Inline[] {
  // The pattern object is shared, so remember where the outer scan was.
  const resume = INLINE.lastIndex;
  const kids = parseInline(src);
  INLINE.lastIndex = resume;
  return kids;
}

const BULLET = /^(\s*)([-*+•]|\d{1,3}[.)])\s+(.*)$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const DIVIDER = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function cells(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  // A bar written with a backslash in front is part of the cell, not a column break.
  const mark = '\u0000';
  return s
    .split('\\|')
    .join(mark)
    .split('|')
    .map((c) => c.split(mark).join('|').trim());
}

function parseList(lines: string[], from: number, indent: number): { block: Block; next: number } {
  const first = BULLET.exec(lines[from])!;
  const ordered = /\d/.test(first[2]);
  const items: ListItem[] = [];
  let i = from;
  while (i < lines.length) {
    const m = BULLET.exec(lines[i]);
    if (!m) {
      // A wrapped line belongs to the item above it.
      if (lines[i].trim() && /^\s+/.test(lines[i]) && items.length) {
        const last = items[items.length - 1];
        last.kids = [...last.kids, { t: 'text', text: '\n' }, ...parseInline(lines[i].trim())];
        i++;
        continue;
      }
      break;
    }
    const depth = m[1].length;
    if (depth < indent) break;
    if (depth >= indent + 2 && items.length) {
      const nested = parseList(lines, i, depth);
      items[items.length - 1].sub = nested.block;
      i = nested.next;
      continue;
    }
    items.push({ kids: parseInline(m[3]) });
    i++;
  }
  return { block: { t: 'list', ordered, start: ordered ? parseInt(first[2], 10) || 1 : 1, items }, next: i };
}

export function parseBlocks(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ t: 'p', kids: parseInline(para.join('\n')) });
    para = [];
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      flush();
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++]);
      i++;
      blocks.push({ t: 'pre', text: body.join('\n') });
      continue;
    }
    if (!line.trim() || RULE.test(line)) {
      flush();
      i++;
      continue;
    }
    const heading = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      flush();
      blocks.push({ t: 'heading', kids: parseInline(heading[1]) });
      i++;
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && DIVIDER.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      flush();
      const head = cells(line).map(parseInline);
      const rows: Inline[][][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        const row = cells(lines[i]).map(parseInline);
        while (row.length < head.length) row.push([]);
        rows.push(row.slice(0, head.length));
        i++;
      }
      blocks.push({ t: 'table', head, rows });
      continue;
    }
    const bullet = BULLET.exec(line);
    if (bullet) {
      flush();
      const list = parseList(lines, i, bullet[1].length);
      blocks.push(list.block);
      i = list.next;
      continue;
    }
    para.push(line.trim());
    i++;
  }
  flush();
  return blocks;
}
