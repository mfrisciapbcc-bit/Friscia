import { openSheetBlob, SheetError, sheetKindOf, type SheetFile, type SheetKind } from '../../lib/pdf';
import { guessDiscipline, parseFileName, readTitleBlock, repeatedLines, toLines, type Line } from './sheetNames';

/**
 * Looks inside a picked file before anything is uploaded: how many sheets it holds and what
 * each one is called. Loaded on demand by the upload dialog because it brings the PDF engine along.
 */

export interface SheetRead {
  /** 1-based page of the file. */
  page: number;
  sheetNumber: string;
  title: string;
  discipline: string;
  revision: string;
  /** False when the sheet number could not be read and was made up from the file name. */
  sure: boolean;
}

export interface FileRead {
  kind: SheetKind;
  pageCount: number;
  sheets: SheetRead[];
}

const short = (s: string, n = 22) => (s.length > n ? s.slice(0, n).trim() : s);

/** The words in and around a page's title block (the right-hand and bottom parts of the sheet). */
async function blockLines(file: SheetFile, pageNumber: number): Promise<{ lines: Line[]; W: number; H: number }> {
  const page = await file.page(pageNumber);
  try {
    const runs = await page.text();
    const W = page.width;
    const H = page.height;
    return { lines: toLines(runs.filter((r) => r.x > 0.45 * W || r.y > 0.55 * H)), W, H };
  } finally {
    page.cleanup();
  }
}

export async function readDrawingFile(file: File, onPage?: (done: number, total: number) => void): Promise<FileRead> {
  const kind = sheetKindOf(file.type, file.name);
  if (!kind) throw new SheetError('unsupported', 'Only PDF, PNG and JPEG files can be added as drawings.');
  const name = parseFileName(file.name);
  const opened = await openSheetBlob(file, kind);
  try {
    const n = opened.pageCount;
    if (n <= 1) {
      let sheetNumber = name.sheetNumber;
      let title = name.title;
      if (kind === 'pdf' && (!sheetNumber || !title)) {
        // The name doesn't say: look at the title block instead.
        const { lines, W, H } = await blockLines(opened, 1).catch(() => ({ lines: [] as Line[], W: 1, H: 1 }));
        const block = readTitleBlock(lines, W, H);
        if (!sheetNumber && block.sheetNumber) {
          sheetNumber = block.sheetNumber;
          title = block.title || title;
        } else if (!title && block.sheetNumber && block.sheetNumber === sheetNumber.toUpperCase()) {
          title = block.title;
        }
      }
      onPage?.(1, 1);
      const sure = !!sheetNumber;
      return {
        kind,
        pageCount: 1,
        sheets: [{ page: 1, sheetNumber: sheetNumber || short(name.base), title: title || name.base, discipline: guessDiscipline(sheetNumber) || 'General', revision: name.revision, sure }],
      };
    }

    const pages: { lines: Line[]; W: number; H: number }[] = [];
    for (let i = 1; i <= n; i++) {
      pages.push(await blockLines(opened, i).catch(() => ({ lines: [], W: 1, H: 1 })));
      onPage?.(i, n);
    }
    const boilerplate = repeatedLines(pages.map((p) => p.lines));
    const fallbackTitle = name.title || name.base;
    const sheets = pages.map((p, i): SheetRead => {
      const block = readTitleBlock(p.lines, p.W, p.H, boilerplate);
      const sure = !!block.sheetNumber;
      return {
        page: i + 1,
        sheetNumber: block.sheetNumber || `${short(name.sheetNumber || name.base)} p${i + 1}`,
        title: block.title || `${fallbackTitle} – page ${i + 1}`,
        discipline: guessDiscipline(block.sheetNumber || name.sheetNumber) || 'General',
        revision: name.revision,
        sure,
      };
    });
    return { kind, pageCount: n, sheets };
  } finally {
    opened.destroy();
  }
}

/** The page of a set that carries a given sheet number, or 0 when none says so. */
export async function findSheetPage(file: SheetFile, sheetNumber: string): Promise<number> {
  const want = sheetNumber.toUpperCase().replace(/[\s\-_]+/g, '');
  if (!want) return 0;
  for (let i = 1; i <= file.pageCount; i++) {
    const { lines, W, H } = await blockLines(file, i).catch(() => ({ lines: [] as Line[], W: 1, H: 1 }));
    if (readTitleBlock(lines, W, H).sheetNumber.replace(/[\s\-_]+/g, '') === want) return i;
  }
  return 0;
}
