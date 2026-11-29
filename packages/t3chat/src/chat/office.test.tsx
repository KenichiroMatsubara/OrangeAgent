import { Document, Packer, Paragraph, Table, TableCell, TableRow, TextRun, HeadingLevel, VerticalMergeType } from 'docx';
import ExcelJS from 'exceljs';
import { strToU8, zipSync } from 'fflate';
import PptxGenJS from 'pptxgenjs';
import { describe, expect, it } from 'vitest';

import { readOffice, type Office } from './office.ts';

const sheetsOf = (office: Office) => {
  if (office.kind !== 'sheets') throw new Error(`expected sheets, got ${office.kind}`);
  return office.sheets;
};

const texts = (office: Office, sheet = 0): string[][] =>
  (sheetsOf(office)[sheet]?.rows ?? []).map((row) => row.cells.map((cell) => cell?.text ?? '·'));

describe('readOffice', () => {
  it('reads a workbook as its sheets lay it out: merged cells, numbers, dates and every sheet a member can see', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('登録用紙');
    sheet.getCell('A1').value = '2026年12月3日 第一例会 登録用紙';
    sheet.mergeCells('A1:C1');
    sheet.getRow(2).values = ['氏名', 'ふりがな', '登録料'];
    sheet.getRow(3).values = ['酒井 英二', 'さかい えいじ', 2000];
    sheet.getCell('C3').numFmt = '#,##0';
    sheet.getCell('A4').value = new Date(Date.UTC(2026, 11, 3));
    sheet.getCell('A4').numFmt = 'yyyy/m/d';
    workbook.addWorksheet('集計').getCell('B2').value = 1;
    workbook.addWorksheet('非表示', { state: 'hidden' }).getCell('A1').value = 'x';
    const bytes = new Uint8Array(await workbook.xlsx.writeBuffer());

    const office = readOffice(bytes, 'xlsx');

    expect(sheetsOf(office).map((each) => each.name)).toEqual(['登録用紙', '集計']);
    expect(texts(office)).toEqual([
      ['2026年12月3日 第一例会 登録用紙', '·', '·'],
      ['氏名', 'ふりがな', '登録料'],
      ['酒井 英二', 'さかい えいじ', '2,000'],
      ['2026/12/3', '', ''],
    ]);
    const first = sheetsOf(office)[0];
    expect(first?.rows[0]?.cells[0]?.colSpan).toBe(3);
    expect(first?.rows[2]?.cells[2]?.align).toBe('right');
    expect(first?.columns.map((column) => column.letter)).toEqual(['A', 'B', 'C']);
    expect(texts(office, 1)).toEqual([['', ''], ['', '1']]);
  });

  it('leaves out the reading a Japanese workbook keeps beside a name', () => {
    const files = {
      '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'),
      'xl/workbook.xml': strToU8('<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="名簿" sheetId="1" r:id="rId1"/></sheets></workbook>'),
      'xl/_rels/workbook.xml.rels': strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="worksheet" Target="/xl/worksheets/sheet1.xml"/></Relationships>'),
      'xl/sharedStrings.xml': strToU8('<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>酒井</t><rPh sb="0" eb="2"><t>サカイ</t></rPh><phoneticPr fontId="1"/></si><si><r><t>英</t></r><r><t>二</t></r><rPh sb="0" eb="2"><t>エイジ</t></rPh></si></sst>'),
      'xl/worksheets/sheet1.xml': strToU8('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="b"><v>1</v></c></row></sheetData></worksheet>'),
    };

    expect(texts(readOffice(zipSync(files), 'xlsx'))).toEqual([['酒井', '英二', 'TRUE']]);
  });

  it('reads a document as its paragraphs and tables, cells merged across and down included', async () => {
    const document = new Document({
      sections: [{
        children: [
          new Paragraph({ text: '12月第一例会のご案内', heading: HeadingLevel.HEADING_1 }),
          new Paragraph({ children: [new TextRun('日時：'), new TextRun({ text: '12月3日', bold: true })] }),
          new Table({
            rows: [
              new TableRow({ children: [new TableCell({ children: [new Paragraph('クラブ')], columnSpan: 2 })] }),
              new TableRow({ children: [new TableCell({ children: [new Paragraph('岡崎RC')], verticalMerge: VerticalMergeType.RESTART }), new TableCell({ children: [new Paragraph('1名')] })] }),
              new TableRow({ children: [new TableCell({ children: [], verticalMerge: VerticalMergeType.CONTINUE }), new TableCell({ children: [new Paragraph('2名')] })] }),
            ],
          }),
        ],
      }],
    });
    const bytes = new Uint8Array(await Packer.toBuffer(document));

    const office = readOffice(bytes, 'docx');

    if (office.kind !== 'document') throw new Error(office.kind);
    const [heading, when, table] = office.blocks;
    expect(heading).toMatchObject({ kind: 'paragraph', text: '12月第一例会のご案内', heading: true });
    expect(when).toMatchObject({ kind: 'paragraph', text: '日時：12月3日', heading: false });
    if (table?.kind !== 'table') throw new Error('expected a table');
    expect(table.rows.map((row) => row.map((cell) => cell === null ? null : `${cell.text}:${cell.colSpan}x${cell.rowSpan}`))).toEqual([
      ['クラブ:2x1'],
      ['岡崎RC:1x2', '1名:1x1'],
      [null, '2名:1x1'],
    ]);
  });

  it('reads a presentation as each slide\'s text in order', async () => {
    const deck = new PptxGenJS();
    deck.addSlide().addText('12月第一例会', { x: 1, y: 1, w: 8, h: 1 });
    const second = deck.addSlide();
    second.addText('参加者', { x: 1, y: 1, w: 8, h: 1 });
    second.addText('酒井 英二', { x: 1, y: 2, w: 8, h: 1 });
    const bytes = new Uint8Array(await deck.write({ outputType: 'arraybuffer' }) as ArrayBuffer);

    expect(readOffice(bytes, 'pptx')).toEqual({ kind: 'slides', slides: [['12月第一例会'], ['参加者', '酒井 英二']] });
  });

  it('says a file that is not a package cannot be opened', () => {
    expect(() => readOffice(new TextEncoder().encode('not a zip'), 'xlsx')).toThrow('このファイルは開けませんでした。');
  });
});
