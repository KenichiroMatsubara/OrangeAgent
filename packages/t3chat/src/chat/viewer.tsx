/**
 * An Excel, Word or PowerPoint file shown in its preview (OrangeAgent's own file): a workbook as
 * its sheets, one at a time, a document as its paragraphs and tables, a presentation as each
 * slide's text. What it reads is `office.ts`; anything it leaves out is in the saved file.
 */
import { type ReactElement, useEffect, useState } from 'react';

import { type DocumentBlock, type Office, type OfficeKind, readOffice, type Sheet, SHEET_COLUMNS, SHEET_ROWS } from './office.ts';

type Reading = { readonly state: 'reading' } | { readonly state: 'read'; readonly office: Office } | { readonly state: 'failed'; readonly message: string };

const ALIGN = { left: 'text-left', center: 'text-center', right: 'text-right' } as const;

function SheetTable({ sheet }: { readonly sheet: Sheet }): ReactElement {
  if (sheet.rows.length === 0) return <p className="px-4 py-6 text-sm text-muted-foreground">このシートは空です。</p>;
  return (
    <table className="border-collapse text-xs" data-office-sheet={sheet.name}>
      <colgroup>
        <col style={{ width: 40 }} />
        {sheet.columns.map((column) => <col key={column.letter} style={{ width: column.width }} />)}
      </colgroup>
      <thead>
        <tr>
          <th className="sticky top-0 left-0 z-20 border border-border bg-muted" />
          {sheet.columns.map((column) => (
            <th key={column.letter} className="sticky top-0 z-10 border border-border bg-muted px-1 py-0.5 font-normal text-muted-foreground">{column.letter}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {sheet.rows.map((row) => (
          <tr key={row.number}>
            <th className="sticky left-0 z-10 border border-border bg-muted px-1 py-0.5 text-right font-normal text-muted-foreground tabular-nums">{row.number}</th>
            {row.cells.map((cell, index) => cell === null ? null : (
              <td
                key={sheet.columns[index]?.letter ?? index}
                colSpan={cell.colSpan}
                rowSpan={cell.rowSpan}
                className={`border border-border/70 bg-background px-1 py-0.5 align-top whitespace-pre-wrap break-words ${ALIGN[cell.align]}`}
              >
                {cell.text}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Workbook({ sheets }: { readonly sheets: ReadonlyArray<Sheet> }): ReactElement {
  const [shown, setShown] = useState(0);
  const sheet = sheets[shown] ?? sheets[0];
  if (sheet === undefined) return <p className="px-4 py-6 text-sm text-muted-foreground">表示できるシートがありません。</p>;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {sheet.truncated ? (
        <p className="border-b border-border px-3 py-1.5 text-xs text-muted-foreground">
          先頭の {SHEET_ROWS.toLocaleString()} 行・{SHEET_COLUMNS} 列だけを表示しています。すべては保存したファイルで見られます。
        </p>
      ) : null}
      <div className="min-h-0 flex-1 overflow-auto">
        <SheetTable sheet={sheet} />
      </div>
      {sheets.length > 1 ? (
        <div role="tablist" aria-label="シート" className="flex shrink-0 gap-1 overflow-x-auto border-t border-border bg-muted/40 px-2 py-1">
          {sheets.map((each, index) => (
            <button
              key={`${index}:${each.name}`}
              type="button"
              role="tab"
              aria-selected={index === shown}
              onClick={() => setShown(index)}
              className={`shrink-0 rounded-md px-2 py-1 text-xs ${index === shown ? 'bg-background font-medium text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
            >
              {each.name || `シート${index + 1}`}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function Block({ block }: { readonly block: DocumentBlock }): ReactElement {
  if (block.kind === 'table') {
    return (
      <div className="my-3 overflow-x-auto">
        <table className="border-collapse text-sm">
          <tbody>
            {block.rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {row.map((cell, index) => cell === null ? null : (
                  <td key={index} colSpan={cell.colSpan} rowSpan={cell.rowSpan} className="border border-border px-2 py-1 align-top whitespace-pre-wrap">{cell.text}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  if (block.text.trim() === '') return <div className="h-4" />;
  const style = `${block.heading ? 'mt-3 text-base font-semibold' : 'text-sm'} ${ALIGN[block.align]} whitespace-pre-wrap leading-relaxed`;
  return <p className={style}>{block.bullet ? `・${block.text}` : block.text}</p>;
}

function Contents({ office }: { readonly office: Office }): ReactElement {
  if (office.kind === 'sheets') return <Workbook sheets={office.sheets} />;
  if (office.kind === 'document') {
    return (
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto max-w-3xl px-5 py-4">{office.blocks.map((block, index) => <Block key={index} block={block} />)}</div>
      </div>
    );
  }
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <ol className="mx-auto flex max-w-3xl flex-col gap-3 px-5 py-4">
        {office.slides.map((lines, index) => (
          <li key={index} className="rounded-lg border border-border px-4 py-3">
            <p className="mb-1 text-xs text-muted-foreground">スライド {index + 1}</p>
            {lines.length === 0 ? <p className="text-sm text-muted-foreground">文字はありません。</p> : lines.map((line, lineIndex) => <p key={lineIndex} className="text-sm whitespace-pre-wrap">{line}</p>)}
          </li>
        ))}
      </ol>
    </div>
  );
}

export function OfficeViewer({ url, kind }: { readonly url: string; readonly kind: OfficeKind }): ReactElement {
  const [reading, setReading] = useState<Reading>({ state: 'reading' });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the file at its URL and ignores the result after cleanup
  useEffect(() => {
    let cancelled = false;
    // oxlint-disable-next-line react/set-state-in-effect -- A new file clears what the previous one read.
    setReading({ state: 'reading' });
    void (async (): Promise<Reading> => {
      const response = await fetch(url);
      if (!response.ok) return { state: 'failed', message: 'ファイルを読み込めませんでした。' };
      return { state: 'read', office: readOffice(new Uint8Array(await response.arrayBuffer()), kind) };
    })()
      .catch((cause: unknown): Reading => ({ state: 'failed', message: cause instanceof Error ? cause.message : 'このファイルは開けませんでした。' }))
      .then((read) => {
        if (!cancelled) setReading(read);
      });
    return () => {
      cancelled = true;
    };
  }, [url, kind]);
  if (reading.state === 'reading') return <p className="flex flex-1 items-center justify-center text-sm text-muted-foreground">読み込んでいます…</p>;
  if (reading.state === 'failed') {
    return (
      <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-1 px-6 text-center">
        <p className="text-sm font-medium">{reading.message}</p>
        <p className="text-xs text-muted-foreground">保存すると、対応したアプリで開けます。</p>
      </div>
    );
  }
  return <Contents office={reading.office} />;
}
