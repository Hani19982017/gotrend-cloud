// The small part of Markdown the AI writes (translations, answers about a document): headings, **bold**, lists, tables.
// Parsed into plain data and drawn by components/Markdown.tsx as React elements — no HTML from the text ever reaches the page.

export type Inline = { t: string; b?: boolean };
export type MdBlock =
  | { kind: 'h'; level: 1 | 2 | 3; text: Inline[] }
  | { kind: 'p'; lines: Inline[][] }
  | { kind: 'ul' | 'ol'; items: Inline[][] }
  | { kind: 'table'; head: Inline[][] | null; rows: Inline[][][] }
  | { kind: 'hr' };

/** "a **b** c" → [{t:'a '},{t:'b',b:true},{t:' c'}]; a lone ** stays as written. */
export function inline(s: string): Inline[] {
  const out: Inline[] = [];
  let rest = s;
  for (;;) {
    const a = rest.indexOf('**');
    const z = a < 0 ? -1 : rest.indexOf('**', a + 2);
    if (a < 0 || z < 0) break;
    if (a > 0) out.push({ t: rest.slice(0, a) });
    if (z > a + 2) out.push({ t: rest.slice(a + 2, z), b: true });
    rest = rest.slice(z + 2);
  }
  if (rest) out.push({ t: rest });
  return out.length ? out : [{ t: '' }];
}

const TABLE_SEP = /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/;
const cells = (line: string) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => inline(c.trim()));
const blank = (row: Inline[][]) => row.every((c) => c.every((x) => !x.t.trim()));

export function parseMarkdown(text: string): MdBlock[] {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const blocks: MdBlock[] = [];
  let para: Inline[][] = [];
  const flush = () => { if (para.length) blocks.push({ kind: 'p', lines: para }); para = []; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();
    if (!t) { flush(); continue; }
    let m: RegExpMatchArray | null;
    if ((m = t.match(/^(#{1,6})\s+(.*)$/))) {
      flush();
      blocks.push({ kind: 'h', level: Math.min(3, m[1].length) as 1 | 2 | 3, text: inline(m[2].replace(/\s+#+$/, '')) });
    } else if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) {
      flush();
      blocks.push({ kind: 'hr' });
    } else if (t.startsWith('|')) {
      flush();
      const rows: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) rows.push(lines[i++].trim());
      i--;
      let head: Inline[][] | null = null;
      let body = rows;
      if (rows.length > 1 && TABLE_SEP.test(rows[1])) { head = cells(rows[0]); body = rows.slice(2); }
      const parsed = body.filter((r) => !TABLE_SEP.test(r)).map(cells);
      blocks.push({ kind: 'table', head: head && !blank(head) ? head : null, rows: parsed });
    } else if (/^[-*•]\s+/.test(t) || /^\d+[.)]\s+/.test(t)) {
      flush();
      const ordered = /^\d+[.)]\s+/.test(t);
      const item = ordered ? /^\d+[.)]\s+/ : /^[-*•]\s+/;
      const items: Inline[][] = [];
      while (i < lines.length && item.test(lines[i].trim())) items.push(inline(lines[i++].trim().replace(item, '')));
      i--;
      blocks.push({ kind: ordered ? 'ol' : 'ul', items });
    } else {
      para.push(inline(t));
    }
  }
  flush();
  return blocks;
}
