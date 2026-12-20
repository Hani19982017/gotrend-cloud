// Draws what the AI wrote (see lib/markdown.ts). Every block picks its own direction, so Arabic lines read right to left
// and German lines left to right inside the same answer.
import React, { useMemo } from 'react';
import { parseMarkdown, type Inline } from '../lib/markdown';

const Text = ({ parts }: { parts: Inline[] }) => (
  <>{parts.map((p, i) => (p.b ? <strong key={i} className="font-bold text-gray-900">{p.t}</strong> : <React.Fragment key={i}>{p.t}</React.Fragment>))}</>
);

export default function Markdown({ text, className = '' }: { text: string; className?: string }) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  return (
    <div className={`space-y-2.5 ${className}`}>
      {blocks.map((b, i) => {
        if (b.kind === 'h') {
          const cls = b.level === 1 ? 'text-[17px] font-bold text-gray-900' : 'text-[15.5px] font-bold text-gray-900';
          return <div key={i} role="heading" aria-level={b.level} className={cls} dir="auto"><Text parts={b.text} /></div>;
        }
        if (b.kind === 'hr') return <hr key={i} className="border-gray-200" />;
        if (b.kind === 'p') return <p key={i} dir="auto">{b.lines.map((l, j) => <React.Fragment key={j}>{j > 0 && <br />}<Text parts={l} /></React.Fragment>)}</p>;
        if (b.kind === 'ul' || b.kind === 'ol') {
          const L = b.kind === 'ul' ? 'ul' : 'ol';
          return (
            <L key={i} className={`space-y-1 ps-5 ${b.kind === 'ul' ? 'list-disc' : 'list-decimal'} marker:text-brand-500`}>
              {b.items.map((it, j) => <li key={j} dir="auto"><Text parts={it} /></li>)}
            </L>
          );
        }
        if (b.kind !== 'table') return null;
        return (
          <div key={i} className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
            <table className="w-full border-collapse text-[14px]" dir="auto">
              {b.head && <thead><tr>{b.head.map((c, j) => <th key={j} dir="auto" className="border-b border-gray-200 bg-gray-50 px-3 py-2 text-start font-bold"><Text parts={c} /></th>)}</tr></thead>}
              <tbody>
                {b.rows.map((r, j) => (
                  <tr key={j} className="border-b border-gray-100 last:border-0">
                    {r.map((c, k) => <td key={k} dir="auto" className={`px-3 py-2 align-top ${k === 0 && r.length > 1 ? 'font-semibold text-gray-600' : ''}`}><Text parts={c} /></td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}
    </div>
  );
}
