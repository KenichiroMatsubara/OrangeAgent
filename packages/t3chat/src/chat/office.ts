/**
 * What an Excel, Word or PowerPoint file says, read in the browser for its preview (OrangeAgent's
 * own file). t3code's Office viewers were left out of the copy (ADR 0201); this reads only what a
 * member checks a file by before saving it: a workbook's cells as its sheets lay them out, a
 * document's paragraphs and tables, and each slide's text. Formatting beyond that (fonts, colours,
 * borders, pictures, charts) is not read; saving the file opens it as it is.
 */
import { unzipSync } from 'fflate';

export type CellAlign = 'left' | 'center' | 'right';

/** One cell as shown: its text, how many columns and rows it covers, and where its text sits. */
export interface SheetCell {
  readonly text: string;
  readonly colSpan: number;
  readonly rowSpan: number;
  readonly align: CellAlign;
}

export interface SheetRow {
  /** The row's number in the sheet, from 1. */
  readonly number: number;
  /** Each shown column's cell, or null where a merged cell above or to the left covers it. */
  readonly cells: ReadonlyArray<SheetCell | null>;
}

export interface Sheet {
  readonly name: string;
  /** The letters of the shown columns, A first. */
  readonly columns: ReadonlyArray<{ readonly letter: string; readonly width: number }>;
  readonly rows: ReadonlyArray<SheetRow>;
  /** Whether the sheet has more rows or columns than are shown. */
  readonly truncated: boolean;
}

export interface TableCell {
  readonly text: string;
  readonly colSpan: number;
  readonly rowSpan: number;
}

export type DocumentBlock =
  | { readonly kind: 'paragraph'; readonly text: string; readonly heading: boolean; readonly align: CellAlign; readonly bullet: boolean }
  | { readonly kind: 'table'; readonly rows: ReadonlyArray<ReadonlyArray<TableCell | null>> };

export type Office =
  | { readonly kind: 'sheets'; readonly sheets: ReadonlyArray<Sheet> }
  | { readonly kind: 'document'; readonly blocks: ReadonlyArray<DocumentBlock> }
  | { readonly kind: 'slides'; readonly slides: ReadonlyArray<ReadonlyArray<string>> };

export type OfficeKind = 'xlsx' | 'docx' | 'pptx';

/** At most this many rows and columns of a sheet are shown. */
export const SHEET_ROWS = 2000;
export const SHEET_COLUMNS = 60;

type Entries = Readonly<Record<string, Uint8Array>>;

const text = new TextDecoder();

const xml = (entries: Entries, path: string): Document | null => {
  const bytes = entries[path];
  if (bytes === undefined) return null;
  const parsed = new DOMParser().parseFromString(text.decode(bytes), 'application/xml');
  return parsed.getElementsByTagName('parsererror').length > 0 ? null : parsed;
};

const descendants = (node: Document | Element, name: string): Element[] => [...node.getElementsByTagNameNS('*', name)];

const children = (node: Element, name: string): Element[] => [...node.children].filter((child) => child.localName === name);

const child = (node: Element, name: string): Element | null => children(node, name)[0] ?? null;

/** An attribute by its local name, whatever namespace prefix the file gave it. */
const attribute = (node: Element, name: string): string | null => {
  for (const each of node.attributes) if (each.localName === name) return each.value;
  return null;
};

/** The relationship a part names another part by (`r:id`), beside any plain `id` it also has. */
const relationId = (node: Element): string => {
  for (const each of node.attributes) if (each.localName === 'id' && (each.namespaceURI ?? '').includes('relationships')) return each.value;
  return '';
};

/** The `val` of a Word property's child, such as a paragraph's style. */
const valueOf = (properties: Element | null, name: string): string => {
  const found = properties ? child(properties, name) : null;
  return found ? attribute(found, 'val') ?? '' : '';
};

/** The relationship targets a part names, by id, as paths in the package. */
const relationships = (entries: Entries, part: string): ReadonlyMap<string, string> => {
  const slash = part.lastIndexOf('/');
  const folder = part.slice(0, slash + 1);
  const rels = xml(entries, `${folder}_rels/${part.slice(slash + 1)}.rels`);
  const targets = new Map<string, string>();
  if (rels === null) return targets;
  for (const relation of descendants(rels, 'Relationship')) {
    const id = relation.getAttribute('Id');
    const target = relation.getAttribute('Target');
    if (!id || !target) continue;
    targets.set(id, resolvePath(folder, target));
  }
  return targets;
};

const resolvePath = (folder: string, target: string): string => {
  if (target.startsWith('/')) return target.slice(1);
  const parts = `${folder}${target}`.split('/');
  const resolved: string[] = [];
  for (const part of parts) {
    if (part === '..') resolved.pop();
    else if (part !== '.' && part !== '') resolved.push(part);
  }
  return resolved.join('/');
};

// Workbooks

/** A shared string's text: its runs, without the phonetic reading Japanese files keep beside it. */
const stringText = (item: Element): string => {
  const own = child(item, 't');
  if (own) return own.textContent ?? '';
  return children(item, 'r').map((run) => child(run, 't')?.textContent ?? '').join('');
};

/** The column of a reference such as `C12`, from 0, and its row, from 1. */
const position = (reference: string): { column: number; row: number } | null => {
  const match = /^\$?([A-Z]{1,3})\$?(\d+)$/u.exec(reference.toUpperCase());
  if (!match?.[1] || !match[2]) return null;
  let column = 0;
  for (const letter of match[1]) column = column * 26 + (letter.charCodeAt(0) - 64);
  return { column: column - 1, row: Number(match[2]) };
};

export const columnLetter = (column: number): string => {
  let rest = column + 1;
  let letters = '';
  while (rest > 0) {
    const remainder = (rest - 1) % 26;
    letters = String.fromCharCode(65 + remainder) + letters;
    rest = Math.floor((rest - 1) / 26);
  }
  return letters;
};

interface CellStyle {
  readonly format: string;
  readonly align: CellAlign | null;
}

/** Excel's built-in number formats a cell can name without the file spelling them out. */
const BUILT_IN_FORMATS: Readonly<Record<number, string>> = {
  1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%',
  14: 'yyyy/m/d', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 18: 'h:mm AM/PM', 19: 'h:mm:ss AM/PM',
  20: 'h:mm', 21: 'h:mm:ss', 22: 'yyyy/m/d h:mm',
  27: 'yyyy/m/d', 28: 'yyyy/m/d', 29: 'yyyy/m/d', 30: 'yyyy/m/d', 31: 'yyyy/m/d', 32: 'h:mm', 33: 'h:mm:ss', 34: 'h:mm', 35: 'h:mm:ss', 36: 'yyyy/m/d',
  37: '#,##0', 38: '#,##0', 39: '#,##0.00', 40: '#,##0.00', 45: 'mm:ss', 46: 'h:mm:ss', 47: 'mm:ss.0',
  50: 'yyyy/m/d', 51: 'yyyy/m/d', 52: 'yyyy/m/d', 53: 'yyyy/m/d', 54: 'yyyy/m/d', 55: 'yyyy/m/d', 56: 'yyyy/m/d', 57: 'yyyy/m/d', 58: 'yyyy/m/d',
};

const ALIGNS: Readonly<Record<string, CellAlign>> = { left: 'left', center: 'center', centerContinuous: 'center', right: 'right' };

const styles = (entries: Entries): ReadonlyArray<CellStyle> => {
  const sheet = xml(entries, 'xl/styles.xml');
  if (sheet === null) return [];
  const custom = new Map<number, string>();
  for (const format of descendants(sheet, 'numFmt')) {
    const id = Number(format.getAttribute('numFmtId'));
    const code = format.getAttribute('formatCode');
    if (Number.isFinite(id) && code !== null) custom.set(id, code);
  }
  const cellXfs = descendants(sheet, 'cellXfs')[0];
  if (cellXfs === undefined) return [];
  return children(cellXfs, 'xf').map((xf): CellStyle => {
    const id = Number(xf.getAttribute('numFmtId') ?? '0');
    const horizontal = child(xf, 'alignment')?.getAttribute('horizontal') ?? '';
    return { format: custom.get(id) ?? BUILT_IN_FORMATS[id] ?? 'General', align: ALIGNS[horizontal] ?? null };
  });
};

/** A format code with its quoted text, escapes and bracketed parts (colours, locales, conditions) taken out. */
const bareFormat = (format: string): string =>
  (format.split(';')[0] ?? '').replace(/"[^"]*"/gu, '').replace(/\\./gu, '').replace(/\[[^\]]*\]/gu, '').replace(/_./gu, '');

const isDateFormat = (format: string): boolean => {
  const bare = bareFormat(format).toLowerCase();
  return bare !== 'general' && /[ymdhs]/u.test(bare.replace(/am\/pm|a\/p/gu, ''));
};

const pad = (value: number): string => String(value).padStart(2, '0');

/** A date serial as the 1900 date system counts it, in the parts a format names. */
const formatDate = (serial: number, format: string): string => {
  const at = new Date(Date.UTC(1899, 11, 30) + Math.round(serial * 86_400_000));
  const bare = bareFormat(format).toLowerCase();
  const date = `${at.getUTCFullYear()}/${at.getUTCMonth() + 1}/${at.getUTCDate()}`;
  const time = bare.includes('s')
    ? `${at.getUTCHours()}:${pad(at.getUTCMinutes())}:${pad(at.getUTCSeconds())}`
    : `${at.getUTCHours()}:${pad(at.getUTCMinutes())}`;
  const hasDate = /[yd]/u.test(bare) || (/m/u.test(bare) && !/h/u.test(bare));
  const hasTime = /h/u.test(bare);
  if (hasDate && hasTime) return `${date} ${time}`;
  return hasTime ? time : date;
};

const plainNumber = (value: number): string => String(Number(value.toPrecision(15)));

const formatNumber = (value: number, format: string): string => {
  if (isDateFormat(format)) return formatDate(value, format);
  const bare = bareFormat(format);
  if (bare === 'General' || bare === '' || bare === '@') return plainNumber(value);
  const decimals = /\.(0+)/u.exec(bare)?.[1]?.length ?? 0;
  const percent = bare.includes('%');
  const shown = percent ? value * 100 : value;
  const grouped = bare.includes(',');
  const number = shown.toLocaleString('ja-JP', { minimumFractionDigits: decimals, maximumFractionDigits: decimals, useGrouping: grouped });
  // A locale tag such as [$-411] names no currency; [$¥-411] and a quoted "¥" do.
  const symbols = format.replace(/\[\$-[^\]]*\]/gu, '');
  const currency = /[¥￥]/u.test(symbols) ? '¥' : symbols.includes('$') ? '$' : '';
  return `${currency}${number}${percent ? '%' : ''}`;
};

const cellText = (cell: Element, strings: ReadonlyArray<string>, style: CellStyle | undefined): string => {
  const type = cell.getAttribute('t') ?? 'n';
  if (type === 'inlineStr') {
    const inline = child(cell, 'is');
    return inline ? stringText(inline) : '';
  }
  const value = child(cell, 'v')?.textContent ?? '';
  if (value === '') return '';
  if (type === 's') return strings[Number(value)] ?? '';
  if (type === 'b') return value === '1' ? 'TRUE' : 'FALSE';
  if (type === 'str' || type === 'e' || type === 'd') return value;
  const number = Number(value);
  return Number.isFinite(number) ? formatNumber(number, style?.format ?? 'General') : value;
};

interface Merge {
  readonly top: number;
  readonly left: number;
  readonly bottom: number;
  readonly right: number;
}

const readSheet = (entries: Entries, name: string, path: string, strings: ReadonlyArray<string>, cellStyles: ReadonlyArray<CellStyle>): Sheet => {
  const sheet = xml(entries, path);
  if (sheet === null) return { name, columns: [], rows: [], truncated: false };
  const values = new Map<string, { text: string; align: CellAlign }>();
  const hiddenRows = new Set<number>();
  let lastRow = 0;
  let lastColumn = -1;
  let rowNumber = 0;
  for (const row of descendants(sheet, 'row')) {
    rowNumber = Number(row.getAttribute('r') ?? rowNumber + 1);
    if (row.getAttribute('hidden') === '1') hiddenRows.add(rowNumber);
    let columnNumber = -1;
    for (const cell of children(row, 'c')) {
      const at = position(cell.getAttribute('r') ?? '');
      columnNumber = at?.column ?? columnNumber + 1;
      const style = cellStyles[Number(cell.getAttribute('s') ?? '0')];
      const shown = cellText(cell, strings, style);
      if (shown === '') continue;
      const numeric = (cell.getAttribute('t') ?? 'n') === 'n';
      values.set(`${rowNumber}:${columnNumber}`, { text: shown, align: style?.align ?? (numeric ? 'right' : 'left') });
      lastRow = Math.max(lastRow, rowNumber);
      lastColumn = Math.max(lastColumn, columnNumber);
    }
  }
  const merges: Merge[] = [];
  for (const merge of descendants(sheet, 'mergeCell')) {
    const [from, to] = (merge.getAttribute('ref') ?? '').split(':');
    const start = position(from ?? '');
    const end = position(to ?? from ?? '');
    if (!start || !end) continue;
    merges.push({ top: start.row, left: start.column, bottom: end.row, right: end.column });
  }
  const widths = new Map<number, number>();
  const hiddenColumns = new Set<number>();
  for (const column of descendants(sheet, 'col')) {
    const min = Number(column.getAttribute('min') ?? '0') - 1;
    const max = Math.min(Number(column.getAttribute('max') ?? '0') - 1, SHEET_COLUMNS * 4);
    const width = Number(column.getAttribute('width') ?? '0');
    for (let index = min; index <= max; index += 1) {
      if (column.getAttribute('hidden') === '1') hiddenColumns.add(index);
      if (width > 0) widths.set(index, Math.round(width * 7 + 5));
    }
  }
  const rowCount = Math.min(lastRow, SHEET_ROWS);
  const columnCount = Math.min(lastColumn + 1, SHEET_COLUMNS);
  const shownColumns = Array.from({ length: columnCount }, (_, index) => index).filter((index) => !hiddenColumns.has(index));
  const covered = new Set<string>();
  const spans = new Map<string, { colSpan: number; rowSpan: number }>();
  for (const merge of merges) {
    if (merge.top > rowCount || merge.left >= columnCount) continue;
    const bottom = Math.min(merge.bottom, rowCount);
    const right = Math.min(merge.right, columnCount - 1);
    const colSpan = shownColumns.filter((index) => index >= merge.left && index <= right).length;
    let rowSpan = 0;
    for (let row = merge.top; row <= bottom; row += 1) if (!hiddenRows.has(row)) rowSpan += 1;
    spans.set(`${merge.top}:${merge.left}`, { colSpan: Math.max(colSpan, 1), rowSpan: Math.max(rowSpan, 1) });
    for (let row = merge.top; row <= bottom; row += 1) {
      for (let column = merge.left; column <= right; column += 1) {
        if (row !== merge.top || column !== merge.left) covered.add(`${row}:${column}`);
      }
    }
  }
  const rows: SheetRow[] = [];
  for (let row = 1; row <= rowCount; row += 1) {
    if (hiddenRows.has(row)) continue;
    rows.push({
      number: row,
      cells: shownColumns.map((column): SheetCell | null => {
        const key = `${row}:${column}`;
        if (covered.has(key)) return null;
        const value = values.get(key);
        const span = spans.get(key);
        return { text: value?.text ?? '', align: value?.align ?? 'left', colSpan: span?.colSpan ?? 1, rowSpan: span?.rowSpan ?? 1 };
      }),
    });
  }
  return {
    name,
    columns: shownColumns.map((index) => ({ letter: columnLetter(index), width: widths.get(index) ?? 64 })),
    rows,
    truncated: lastRow > SHEET_ROWS || lastColumn + 1 > SHEET_COLUMNS,
  };
};

const readWorkbook = (entries: Entries): Office => {
  const workbook = xml(entries, 'xl/workbook.xml');
  if (workbook === null) throw new Error('ブックを読めませんでした。');
  const targets = relationships(entries, 'xl/workbook.xml');
  const shared = xml(entries, 'xl/sharedStrings.xml');
  const strings = shared === null ? [] : descendants(shared, 'si').map(stringText);
  const cellStyles = styles(entries);
  const sheets = descendants(workbook, 'sheet')
    .filter((sheet) => sheet.getAttribute('state') !== 'hidden' && sheet.getAttribute('state') !== 'veryHidden')
    .flatMap((sheet): Sheet[] => {
      const target = targets.get(relationId(sheet));
      return target === undefined ? [] : [readSheet(entries, sheet.getAttribute('name') ?? '', target, strings, cellStyles)];
    });
  return { kind: 'sheets', sheets };
};

// Documents

/** The text a run of Word paragraphs holds, in order: its text, tabs and breaks, without deleted text, field codes or ruby. */
const wordText = (node: Element): string => {
  let shown = '';
  for (const each of node.children) {
    const name = each.localName;
    if (name === 't') shown += each.textContent ?? '';
    else if (name === 'tab') shown += '\t';
    else if (name === 'br' || name === 'cr') shown += '\n';
    else if (name === 'delText' || name === 'instrText' || name === 'rt' || name === 'pPr' || name === 'rPr') continue;
    else shown += wordText(each);
  }
  return shown;
};

const HEADING = /heading|title|見出し|表題/iu;

const paragraph = (node: Element): DocumentBlock => {
  const properties = child(node, 'pPr');
  const justify = valueOf(properties, 'jc');
  return {
    kind: 'paragraph',
    text: wordText(node),
    heading: HEADING.test(valueOf(properties, 'pStyle')),
    align: justify === 'center' ? 'center' : justify === 'right' || justify === 'end' ? 'right' : 'left',
    bullet: properties !== null && child(properties, 'numPr') !== null,
  };
};

const table = (node: Element): DocumentBlock => {
  const rows: Array<Array<TableCell | null>> = [];
  // Where each cell of a vertical merge started: its row and its place in that row, by grid column.
  const started = new Map<number, { row: number; index: number }>();
  for (const row of children(node, 'tr')) {
    const cells: Array<TableCell | null> = [];
    let gridColumn = 0;
    for (const cell of children(row, 'tc')) {
      const properties = child(cell, 'tcPr');
      const span = Math.max(Number(valueOf(properties, 'gridSpan') || '1'), 1);
      const merge = properties ? child(properties, 'vMerge') : null;
      const continues = merge !== null && attribute(merge, 'val') !== 'restart';
      const content = [...cell.children]
        .filter((each) => each.localName === 'p' || each.localName === 'tbl')
        .map((each) => wordText(each))
        .join('\n');
      const begun = started.get(gridColumn);
      const startRow = begun ? rows[begun.row] : undefined;
      const above = begun ? startRow?.[begun.index] : undefined;
      if (continues && begun && startRow && above) {
        startRow[begun.index] = { ...above, rowSpan: above.rowSpan + 1 };
        cells.push(null);
      } else {
        if (merge !== null) started.set(gridColumn, { row: rows.length, index: cells.length });
        else started.delete(gridColumn);
        cells.push({ text: content, colSpan: span, rowSpan: 1 });
      }
      gridColumn += span;
    }
    rows.push(cells);
  }
  return { kind: 'table', rows };
};

const blocksOf = (node: Element): DocumentBlock[] =>
  [...node.children].flatMap((each): DocumentBlock[] => {
    if (each.localName === 'p') return [paragraph(each)];
    if (each.localName === 'tbl') return [table(each)];
    if (each.localName === 'sdt') {
      const content = child(each, 'sdtContent');
      return content ? blocksOf(content) : [];
    }
    return [];
  });

const readDocument = (entries: Entries): Office => {
  const document = xml(entries, 'word/document.xml');
  const body = document ? descendants(document, 'body')[0] : undefined;
  if (body === undefined) throw new Error('文書を読めませんでした。');
  return { kind: 'document', blocks: blocksOf(body) };
};

// Presentations

const readPresentation = (entries: Entries): Office => {
  const presentation = xml(entries, 'ppt/presentation.xml');
  if (presentation === null) throw new Error('プレゼンテーションを読めませんでした。');
  const targets = relationships(entries, 'ppt/presentation.xml');
  const slides = descendants(presentation, 'sldId').map((slide) => {
    const target = targets.get(relationId(slide));
    const page = target ? xml(entries, target) : null;
    if (page === null) return [];
    return descendants(page, 'p')
      .filter((each) => each.namespaceURI?.includes('drawingml') ?? false)
      .map((each) => descendants(each, 't').map((run) => run.textContent ?? '').join(''))
      .filter((line) => line.trim() !== '');
  });
  return { kind: 'slides', slides };
};

/** Which parts of the package a preview reads; pictures and the rest are left zipped. */
const wanted = (kind: OfficeKind) => (file: { readonly name: string }): boolean => {
  if (!file.name.endsWith('.xml') && !file.name.endsWith('.rels')) return false;
  if (kind === 'xlsx') return file.name.startsWith('xl/') && !file.name.startsWith('xl/media/');
  if (kind === 'docx') return file.name === 'word/document.xml';
  return file.name === 'ppt/presentation.xml' || file.name === 'ppt/_rels/presentation.xml.rels' || /^ppt\/slides\/slide\d+\.xml$/u.test(file.name);
};

export const readOffice = (bytes: Uint8Array, kind: OfficeKind): Office => {
  let entries: Entries;
  try {
    entries = unzipSync(bytes, { filter: wanted(kind) });
  } catch {
    throw new Error('このファイルは開けませんでした。壊れているか、古い形式のファイルです。');
  }
  if (kind === 'xlsx') return readWorkbook(entries);
  if (kind === 'docx') return readDocument(entries);
  return readPresentation(entries);
};
