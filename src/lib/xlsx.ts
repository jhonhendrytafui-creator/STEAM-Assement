// ─────────────────────────────────────────────────────────────
// A small .xlsx writer: one worksheet, styled cells, merged cells, column
// widths and frozen panes. Enough for a formatted report, nothing more.
//
// A CSV cannot carry any formatting (no bold headers, no merged rubric
// headers, no column widths), so the Student Score export is an .xlsx. An
// .xlsx is a zip of a few XML files; this writes them and stores them in the
// zip uncompressed, which every spreadsheet app (Excel, Google Sheets,
// Numbers, LibreOffice) reads. No dependency, and no formula is ever written:
// every value is a plain string or number, so a student's project title that
// starts with "=" stays text.
// ─────────────────────────────────────────────────────────────

export interface XlsxStyle {
    bold?: boolean;
    italic?: boolean;
    /** Font size in points. Default 11. */
    size?: number;
    /** Font colour, 'RRGGBB'. */
    color?: string;
    /** Solid background, 'RRGGBB'. */
    fill?: string;
    hAlign?: 'left' | 'center' | 'right';
    vAlign?: 'top' | 'center' | 'bottom';
    wrap?: boolean;
    /** Thin border on all four sides. */
    border?: boolean;
}

export interface XlsxCell {
    value: string | number | null;
    style?: XlsxStyle;
}

export interface XlsxSheet {
    name: string;
    /** Row by row from A1. A null or missing cell is left empty. */
    rows: Array<Array<XlsxCell | null>>;
    /** Ranges to merge, zero-based and inclusive. */
    merges?: Array<{ fromRow: number; fromCol: number; toRow: number; toCol: number }>;
    /** Column widths in characters, by column index. */
    colWidths?: number[];
    /** Row heights in points, by row index. */
    rowHeights?: Record<number, number>;
    /** Rows above and columns left of this point stay in view when scrolling. */
    freeze?: { rows: number; cols: number };
    /** Print in landscape, scaled to one page wide. */
    landscape?: boolean;
}

/** Column letters for a zero-based index: 0 -> A, 26 -> AA. */
export function columnName(index: number): string {
    let name = '';
    let n = index + 1;
    while (n > 0) {
        const rem = (n - 1) % 26;
        name = String.fromCharCode(65 + rem) + name;
        n = Math.floor((n - 1) / 26);
    }
    return name;
}

const cellRef = (row: number, col: number) => `${columnName(col)}${row + 1}`;

/** Escape text for XML, dropping control characters XML 1.0 cannot hold. */
function xmlText(value: string): string {
    return value
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/** A sheet name Excel accepts: no []:*?/\ and at most 31 characters. */
function sheetName(name: string): string {
    const clean = name.replace(/[[\]:*?/\\]/g, ' ').trim().slice(0, 31);
    return clean || 'Sheet1';
}

const argb = (hex: string) => `FF${hex.replace('#', '').toUpperCase()}`;

// ── Styles ──────────────────────────────────────────────────
// Each distinct style becomes one entry in styles.xml; cells point at it.

class StyleTable {
    private fonts = ['<font><sz val="11"/><name val="Calibri"/><family val="2"/></font>'];
    private fills = [
        '<fill><patternFill patternType="none"/></fill>',
        '<fill><patternFill patternType="gray125"/></fill>',
    ];
    private borders = [
        '<border><left/><right/><top/><bottom/><diagonal/></border>',
        '<border>'
        + ['left', 'right', 'top', 'bottom'].map(side => `<${side} style="thin"><color rgb="FFBFBFBF"/></${side}>`).join('')
        + '<diagonal/></border>',
    ];
    private xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'];
    private xfIndex = new Map<string, number>();

    private indexOf(list: string[], entry: string): number {
        const found = list.indexOf(entry);
        if (found >= 0) return found;
        list.push(entry);
        return list.length - 1;
    }

    /** The cellXfs index for a style, 0 for none. */
    id(style: XlsxStyle | undefined): number {
        if (!style) return 0;
        const key = JSON.stringify(style);
        const known = this.xfIndex.get(key);
        if (known !== undefined) return known;

        const font = '<font>'
            + (style.bold ? '<b/>' : '')
            + (style.italic ? '<i/>' : '')
            + `<sz val="${style.size ?? 11}"/>`
            + (style.color ? `<color rgb="${argb(style.color)}"/>` : '')
            + '<name val="Calibri"/><family val="2"/></font>';
        const fontId = this.indexOf(this.fonts, font);
        const fillId = style.fill
            ? this.indexOf(this.fills, `<fill><patternFill patternType="solid"><fgColor rgb="${argb(style.fill)}"/><bgColor indexed="64"/></patternFill></fill>`)
            : 0;
        const borderId = style.border ? 1 : 0;

        const align = (style.hAlign ? ` horizontal="${style.hAlign}"` : '')
            + ` vertical="${style.vAlign ?? 'center'}"`
            + (style.wrap ? ' wrapText="1"' : '');

        this.xfs.push(
            `<xf numFmtId="0" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0"`
            + ' applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">'
            + `<alignment${align}/></xf>`,
        );
        const id = this.xfs.length - 1;
        this.xfIndex.set(key, id);
        return id;
    }

    xml(): string {
        return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            + `<fonts count="${this.fonts.length}">${this.fonts.join('')}</fonts>`
            + `<fills count="${this.fills.length}">${this.fills.join('')}</fills>`
            + `<borders count="${this.borders.length}">${this.borders.join('')}</borders>`
            + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
            + `<cellXfs count="${this.xfs.length}">${this.xfs.join('')}</cellXfs>`
            + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
            + '</styleSheet>';
    }
}

// ── Worksheet ───────────────────────────────────────────────

function worksheetXml(sheet: XlsxSheet, styles: StyleTable): string {
    const parts: string[] = [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
        + ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
    ];
    if (sheet.landscape) parts.push('<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>');

    parts.push('<sheetViews><sheetView workbookViewId="0">');
    const freeze = sheet.freeze;
    if (freeze && (freeze.rows > 0 || freeze.cols > 0)) {
        const pane = freeze.rows > 0 && freeze.cols > 0 ? 'bottomRight' : freeze.rows > 0 ? 'bottomLeft' : 'topRight';
        parts.push(
            '<pane'
            + (freeze.cols > 0 ? ` xSplit="${freeze.cols}"` : '')
            + (freeze.rows > 0 ? ` ySplit="${freeze.rows}"` : '')
            + ` topLeftCell="${cellRef(freeze.rows, freeze.cols)}" activePane="${pane}" state="frozen"/>`,
        );
    }
    parts.push('</sheetView></sheetViews>');
    parts.push('<sheetFormatPr defaultRowHeight="15"/>');

    if (sheet.colWidths?.length) {
        parts.push('<cols>');
        sheet.colWidths.forEach((width, i) => {
            parts.push(`<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`);
        });
        parts.push('</cols>');
    }

    parts.push('<sheetData>');
    sheet.rows.forEach((row, r) => {
        const height = sheet.rowHeights?.[r];
        parts.push(`<row r="${r + 1}"${height ? ` ht="${height}" customHeight="1"` : ''}>`);
        row.forEach((cell, c) => {
            if (!cell) return;
            const ref = cellRef(r, c);
            const s = styles.id(cell.style);
            const sAttr = s ? ` s="${s}"` : '';
            if (cell.value === null || cell.value === '') {
                parts.push(`<c r="${ref}"${sAttr}/>`);
            } else if (typeof cell.value === 'number' && Number.isFinite(cell.value)) {
                parts.push(`<c r="${ref}"${sAttr}><v>${cell.value}</v></c>`);
            } else {
                parts.push(`<c r="${ref}"${sAttr} t="inlineStr"><is><t xml:space="preserve">${xmlText(String(cell.value))}</t></is></c>`);
            }
        });
        parts.push('</row>');
    });
    parts.push('</sheetData>');

    if (sheet.merges?.length) {
        parts.push(`<mergeCells count="${sheet.merges.length}">`);
        sheet.merges.forEach(m => {
            parts.push(`<mergeCell ref="${cellRef(m.fromRow, m.fromCol)}:${cellRef(m.toRow, m.toCol)}"/>`);
        });
        parts.push('</mergeCells>');
    }

    parts.push('<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>');
    if (sheet.landscape) parts.push('<pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/>');
    parts.push('</worksheet>');
    return parts.join('');
}

// ── Zip (stored, no compression) ────────────────────────────

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
        table[n] = c >>> 0;
    }
    return table;
})();

function crc32(data: Uint8Array): number {
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < data.length; i++) crc = CRC_TABLE[(crc ^ data[i]) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
}

function zipStored(files: Array<{ name: string; data: Uint8Array }>): Uint8Array {
    const encoder = new TextEncoder();
    const now = new Date();
    const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2);
    const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();

    const chunks: Uint8Array[] = [];
    const central: Uint8Array[] = [];
    let offset = 0;

    for (const file of files) {
        const name = encoder.encode(file.name);
        const crc = crc32(file.data);
        const size = file.data.length;

        const local = new DataView(new ArrayBuffer(30));
        local.setUint32(0, 0x04034B50, true);
        local.setUint16(4, 20, true);
        local.setUint16(6, 0x0800, true); // UTF-8 names
        local.setUint16(8, 0, true);      // stored
        local.setUint16(10, dosTime, true);
        local.setUint16(12, dosDate, true);
        local.setUint32(14, crc, true);
        local.setUint32(18, size, true);
        local.setUint32(22, size, true);
        local.setUint16(26, name.length, true);
        local.setUint16(28, 0, true);
        chunks.push(new Uint8Array(local.buffer), name, file.data);

        const entry = new DataView(new ArrayBuffer(46));
        entry.setUint32(0, 0x02014B50, true);
        entry.setUint16(4, 20, true);
        entry.setUint16(6, 20, true);
        entry.setUint16(8, 0x0800, true);
        entry.setUint16(10, 0, true);
        entry.setUint16(12, dosTime, true);
        entry.setUint16(14, dosDate, true);
        entry.setUint32(16, crc, true);
        entry.setUint32(20, size, true);
        entry.setUint32(24, size, true);
        entry.setUint16(28, name.length, true);
        entry.setUint32(42, offset, true);
        central.push(new Uint8Array(entry.buffer), name);

        offset += 30 + name.length + size;
    }

    const centralSize = central.reduce((sum, c) => sum + c.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054B50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, centralSize, true);
    end.setUint32(16, offset, true);

    const all = [...chunks, ...central, new Uint8Array(end.buffer)];
    const out = new Uint8Array(all.reduce((sum, c) => sum + c.length, 0));
    let pos = 0;
    for (const c of all) {
        out.set(c, pos);
        pos += c.length;
    }
    return out;
}

/** The .xlsx file's bytes for one worksheet. */
export function buildXlsx(sheet: XlsxSheet): Uint8Array {
    const styles = new StyleTable();
    const sheetXml = worksheetXml(sheet, styles); // fills the style table
    const encoder = new TextEncoder();
    const xml = (s: string) => encoder.encode(s);
    const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

    return zipStored([
        {
            name: '[Content_Types].xml',
            data: xml(head
                + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                + '<Default Extension="xml" ContentType="application/xml"/>'
                + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
                + '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
                + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
                + '</Types>'),
        },
        {
            name: '_rels/.rels',
            data: xml(head
                + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
                + '</Relationships>'),
        },
        {
            name: 'xl/workbook.xml',
            data: xml(head
                + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
                + ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
                + `<sheets><sheet name="${xmlText(sheetName(sheet.name))}" sheetId="1" r:id="rId1"/></sheets>`
                + '</workbook>'),
        },
        {
            name: 'xl/_rels/workbook.xml.rels',
            data: xml(head
                + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
                + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
                + '</Relationships>'),
        },
        { name: 'xl/worksheets/sheet1.xml', data: xml(sheetXml) },
        { name: 'xl/styles.xml', data: xml(styles.xml()) },
    ]);
}
