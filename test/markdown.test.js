// The Markdown the AI writes (translations, answers) is turned into plain blocks; nothing is passed on as HTML.
import test from 'node:test';
import assert from 'node:assert/strict';

const md = await import('../client/src/lib/markdown.ts');

test('bold, headings, lists and tables become blocks', () => {
  const b = md.parseMarkdown('# عقد الكهربا\n\n**رقم العقد:** SV-1\nسطر تاني\n\n- أول\n- **تاني**\n\n1. واحد\n2. اتنين\n\n| | |\n|---|---|\n| البداية | 01.05.2025 |\n| المدة | 24 شهر |\n\n---');
  assert.deepEqual(b.map((x) => x.kind), ['h', 'p', 'ul', 'ol', 'table', 'hr']);
  assert.equal(b[0].level, 1);
  assert.deepEqual(b[1].lines[0], [{ t: 'رقم العقد:', b: true }, { t: ' SV-1' }]);
  assert.equal(b[1].lines.length, 2);
  assert.deepEqual(b[2].items[1], [{ t: 'تاني', b: true }]);
  assert.equal(b[4].head, null, 'an empty header row is dropped');
  assert.equal(b[4].rows.length, 2);
  assert.deepEqual(b[4].rows[0].map((c) => c[0].t), ['البداية', '01.05.2025']);
});

test('a table with a real header keeps it; a lone ** stays text; HTML stays text', () => {
  const b = md.parseMarkdown('| Name | Betrag |\n|:--|--:|\n| Miete | 900 € |');
  assert.deepEqual(b[0].head.map((c) => c[0].t), ['Name', 'Betrag']);
  assert.deepEqual(md.inline('5 ** 2'), [{ t: '5 ** 2' }]);
  const h = md.parseMarkdown('<img src=x onerror=alert(1)>');
  assert.equal(h[0].kind, 'p');
  assert.equal(h[0].lines[0][0].t, '<img src=x onerror=alert(1)>');
});
