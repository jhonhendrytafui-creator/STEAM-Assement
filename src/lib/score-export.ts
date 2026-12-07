// ─────────────────────────────────────────────────────────────
// The Student Score download: one table, written as a formatted .xlsx or a
// plain CSV with the same layout.
//
// The screen shows percentages; the download shows every score on a scale of
// 100, rounded to a whole number, so it can go straight into a mark book.
// Each selected rubric gets a parent header ("C3 · Imagine & Plan, total 32
// points") over two columns: the rubric's total points as marked, and the
// student's score out of 100.
// ─────────────────────────────────────────────────────────────

import { buildXlsx, type XlsxCell, type XlsxSheet, type XlsxStyle } from '@/lib/xlsx';

export interface ScoreExportRubric {
    id: string;
    code: string;
    name: string;
    /** Highest total a group can get on this rubric: criteria × top level. */
    maxPoints: number;
    /** Criteria carry different weights, so the score is not points ÷ maximum. */
    weighted: boolean;
}

export interface ScoreExportRow {
    studentName: string;
    groupNumber: number | string;
    projectTitle: string;
    /** Peer-assessment multiplier as shown on screen ('×1.05'), when weighting is on. */
    contribution?: string;
    rubrics: Record<string, {
        assessed: boolean;
        /** Sum of the criterion levels the group was given. */
        points: number;
        /** The student's score, 0 to 100, unrounded. */
        percentage: number;
    }>;
}

export interface ScoreExportOptions {
    className: string;
    academicYear: string;
    contributionOn: boolean;
    groupedByGroup: boolean;
}

type Value = string | number | null;

interface Column {
    /** Parent header, for the two columns under a rubric. */
    parent?: string;
    header: string;
    width: number;
    align: 'left' | 'center';
    kind: 'text' | 'points' | 'score';
}

interface ScoreTable {
    title: string;
    subtitle: string;
    columns: Column[];
    rows: Array<{ values: Value[]; band: boolean }>;
    notes: string[];
}

/** A score out of 100 as a whole number. */
export const scoreOutOf100 = (percentage: number) => Math.round(Math.min(Math.max(percentage, 0), 100));

const roundPoints = (points: number) => Math.round(points * 100) / 100;

function buildScoreTable(rubrics: ScoreExportRubric[], rows: ScoreExportRow[], options: ScoreExportOptions): ScoreTable {
    const showAverage = rubrics.length > 1;

    const columns: Column[] = [
        { header: 'Student Name', width: 30, align: 'left', kind: 'text' },
        { header: 'Group', width: 8, align: 'center', kind: 'text' },
        { header: 'Project Title', width: 38, align: 'left', kind: 'text' },
    ];
    if (options.contributionOn) columns.push({ header: 'Contribution', width: 19, align: 'center', kind: 'text' });
    rubrics.forEach(r => {
        const parent = `${r.code} · ${r.name}${r.weighted ? ' *' : ''}\n(Total ${roundPoints(r.maxPoints)} points)`;
        columns.push({ parent, header: `Points (/${roundPoints(r.maxPoints)})`, width: 13, align: 'center', kind: 'points' });
        columns.push({ parent, header: 'Score (/100)', width: 13, align: 'center', kind: 'score' });
    });
    if (showAverage) columns.push({ header: 'Average (/100)', width: 14, align: 'center', kind: 'score' });

    let band = false;
    let lastGroup: unknown = undefined;
    const body = rows.map((row, i) => {
        // Shade alternate groups (or alternate rows, when sorted A-Z) so a
        // row is easy to follow across a wide sheet.
        if (options.groupedByGroup) {
            if (i > 0 && row.groupNumber !== lastGroup) band = !band;
            lastGroup = row.groupNumber;
        } else {
            band = i % 2 === 1;
        }

        const values: Value[] = [row.studentName, row.groupNumber ?? null, row.projectTitle];
        if (options.contributionOn) values.push(row.contribution ?? '—');

        const assessed: number[] = [];
        rubrics.forEach(r => {
            const a = row.rubrics[r.id];
            if (a?.assessed) {
                values.push(roundPoints(a.points), scoreOutOf100(a.percentage));
                assessed.push(Math.min(Math.max(a.percentage, 0), 100));
            } else {
                values.push(null, null);
            }
        });
        if (showAverage) {
            values.push(assessed.length ? scoreOutOf100(assessed.reduce((s, p) => s + p, 0) / assessed.length) : null);
        }
        return { values, band };
    });

    const notes = [
        'Score (/100): the student\'s score on that rubric out of 100, rounded to a whole number.',
        'Points: the rubric total as marked for the group, the sum of every criterion level; the maximum is in the rubric header.',
    ];
    const weighted = rubrics.filter(r => r.weighted);
    if (weighted.length) {
        notes.push(`* ${weighted.map(r => r.code).join(', ')}: criteria are weighted differently, so the score follows the weights rather than points ÷ maximum.`);
    }
    if (options.contributionOn) {
        notes.push('Contribution: the peer-assessment multiplier. It is already applied to Score (/100); Points are the group\'s marks before it.');
    }
    if (showAverage) notes.push('Average (/100): the mean of the rubrics the student has been assessed on.');
    notes.push('— : not assessed yet.');

    const date = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
    return {
        title: `STEAM Student Scores — Class ${options.className}`,
        subtitle: `Academic year ${options.academicYear}  ·  ${rows.length} students  ·  Downloaded ${date}`,
        columns,
        rows: body,
        notes,
    };
}

// ── CSV ─────────────────────────────────────────────────────

// Escape one CSV field: quote it, double any inner quotes, and defuse
// spreadsheet formulas. Students choose their own project titles, so a title
// starting with = + - or @ would otherwise execute in Excel.
function csvCell(value: Value): string {
    const text = value === null || value === undefined ? '' : String(value);
    const safe = typeof value === 'string' && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
    return `"${safe.replace(/"/g, '""')}"`;
}

/** CSV text with two header rows: the rubric, then Points / Score under it. */
export function scoresToCsv(rubrics: ScoreExportRubric[], rows: ScoreExportRow[], options: ScoreExportOptions): string {
    const table = buildScoreTable(rubrics, rows, options);
    const top = table.columns.map((c, i) => {
        if (!c.parent) return c.header;
        // A CSV cannot merge cells: name the rubric over its first column only.
        return table.columns[i - 1]?.parent === c.parent ? '' : c.parent.replace('\n', ' ');
    });
    const sub = table.columns.map(c => (c.parent ? c.header : ''));
    const lines = [top, sub, ...table.rows.map(r => r.values.map(v => (v === null ? '—' : v)))];
    // CRLF and a UTF-8 BOM so Excel on Windows opens it with the right
    // encoding instead of mangling accented names.
    return '﻿' + lines.map(line => line.map(csvCell).join(',')).join('\r\n');
}

// ── Excel ───────────────────────────────────────────────────

const COLORS = {
    title: '78350F',
    muted: '6B7280',
    headerFill: '92400E',
    headerText: 'FFFFFF',
    subFill: 'FEF3C7',
    subText: '78350F',
    band: 'FFF8EB',
    text: '1F2937',
    high: '047857',   // 80 and above, as on screen
    mid: 'B45309',    // 60 to 79
    low: 'B91C1C',    // below 60
};

function scoreColor(score: number): string {
    return score >= 80 ? COLORS.high : score >= 60 ? COLORS.mid : COLORS.low;
}

/** The .xlsx bytes: title, merged rubric headers, aligned and bordered table, notes. */
export function scoresToXlsx(rubrics: ScoreExportRubric[], rows: ScoreExportRow[], options: ScoreExportOptions): Uint8Array {
    const table = buildScoreTable(rubrics, rows, options);
    const width = table.columns.length;
    const sheetRows: XlsxSheet['rows'] = [];
    const merges: NonNullable<XlsxSheet['merges']> = [];
    const rowHeights: Record<number, number> = {};

    // Title and subtitle, across the whole table.
    sheetRows.push([{ value: table.title, style: { bold: true, size: 15, color: COLORS.title } }]);
    rowHeights[0] = 24;
    sheetRows.push([{ value: table.subtitle, style: { italic: true, color: COLORS.muted } }]);
    merges.push({ fromRow: 0, fromCol: 0, toRow: 0, toCol: width - 1 });
    merges.push({ fromRow: 1, fromCol: 0, toRow: 1, toCol: width - 1 });
    sheetRows.push([]);

    // Two header rows. A column with no rubric spans both; a rubric's name
    // spans its two columns.
    const headerTop = 3;
    const parentStyle: XlsxStyle = {
        bold: true, color: COLORS.headerText, fill: COLORS.headerFill,
        hAlign: 'center', wrap: true, border: true,
    };
    const subStyle: XlsxStyle = {
        bold: true, color: COLORS.subText, fill: COLORS.subFill,
        hAlign: 'center', wrap: true, border: true,
    };
    const top: XlsxCell[] = [];
    const sub: XlsxCell[] = [];
    table.columns.forEach((c, i) => {
        if (!c.parent) {
            const style = { ...parentStyle, hAlign: c.align };
            top.push({ value: c.header, style });
            sub.push({ value: null, style });
            merges.push({ fromRow: headerTop, fromCol: i, toRow: headerTop + 1, toCol: i });
            return;
        }
        const first = table.columns[i - 1]?.parent !== c.parent;
        top.push({ value: first ? c.parent : null, style: parentStyle });
        sub.push({ value: c.header, style: subStyle });
        if (first) merges.push({ fromRow: headerTop, fromCol: i, toRow: headerTop, toCol: i + 1 });
    });
    sheetRows.push(top, sub);
    rowHeights[headerTop] = 46;
    rowHeights[headerTop + 1] = 20;

    // Body.
    table.rows.forEach(row => {
        const fill = row.band ? COLORS.band : undefined;
        sheetRows.push(row.values.map((value, i) => {
            const c = table.columns[i];
            const base: XlsxStyle = { border: true, fill, hAlign: c.align, color: COLORS.text, wrap: c.kind === 'text' && c.align === 'left' };
            if (value === null) return { value: '—', style: { ...base, hAlign: 'center', color: COLORS.muted } };
            if (c.kind === 'score' && typeof value === 'number') {
                return { value, style: { ...base, bold: true, color: scoreColor(value) } };
            }
            return { value, style: base };
        }));
    });

    // Notes under the table.
    sheetRows.push([]);
    sheetRows.push([{ value: 'Notes', style: { bold: true, color: COLORS.title } }]);
    // Not merged: unmerged text runs on into the empty cells beside it.
    table.notes.forEach(note => {
        sheetRows.push([{ value: note, style: { color: COLORS.muted } }]);
    });

    return buildXlsx({
        name: `Scores ${options.className}`,
        rows: sheetRows,
        merges,
        rowHeights,
        colWidths: table.columns.map(c => c.width),
        freeze: { rows: headerTop + 2, cols: 1 },
        landscape: true,
    });
}
