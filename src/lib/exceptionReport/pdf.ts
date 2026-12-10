import type { ExceptionLetterData } from "./letter";

/**
 * Minimal dependency-free PDF writer (Helvetica, text only, Letter size) for the
 * "copy of the manifest" attached to the exception letter. Deliberately simple:
 * no images, no tables. It is a ManifestMate summary of the live RCRAInfo record,
 * NOT EPA's printed manifest form, and says so on the first page.
 */

export type Row = { text: string; bold?: boolean; size?: number; gap?: number; pageBreak?: boolean };

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN = 54;
const LEADING = 1.3;

function latin1(text: string): string {
  // Base-14 fonts only cover WinAnsi; anything else becomes "?".
  return text
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/·/g, "-")
    .replace(/[^\x20-\x7e\xa0-\xff]/g, "?");
}

function escapePdf(text: string): string {
  return latin1(text).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function wrap(text: string, size: number, bold: boolean): string[] {
  const avgChar = size * (bold ? 0.56 : 0.52);
  const max = Math.max(20, Math.floor((PAGE_W - 2 * MARGIN) / avgChar));
  const out: string[] = [];
  for (const para of latin1(text).split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      if (word.length > max) {
        if (line) out.push(line);
        for (let i = 0; i < word.length; i += max) out.push(word.slice(i, i + max));
        line = "";
        continue;
      }
      if ((line + " " + word).trim().length > max) {
        out.push(line);
        line = word;
      } else {
        line = (line + " " + word).trim();
      }
    }
    out.push(line);
  }
  return out;
}

export function renderRows(rows: Row[]): Buffer {
  const pages: string[] = [];
  let ops: string[] = [];
  let y = PAGE_H - MARGIN;
  const flush = () => {
    pages.push(ops.join("\n"));
    ops = [];
    y = PAGE_H - MARGIN;
  };
  for (const row of rows) {
    if (row.pageBreak && ops.length) flush();
    const size = row.size ?? 10;
    y -= row.gap ?? 0;
    for (const line of wrap(row.text, size, !!row.bold)) {
      if (y - size * LEADING < MARGIN) flush();
      y -= size * LEADING;
      if (line) ops.push(`BT /${row.bold ? "F2" : "F1"} ${size} Tf ${MARGIN} ${y.toFixed(2)} Td (${escapePdf(line)}) Tj ET`);
    }
  }
  flush();

  // Objects: 1 catalog, 2 pages, 3 F1, 4 F2, then per page: page + content.
  const objs: string[] = [];
  const kids: string[] = [];
  objs[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objs[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  objs[4] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";
  pages.forEach((content, i) => {
    const pageNo = 5 + i * 2;
    kids.push(`${pageNo} 0 R`);
    objs[pageNo] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] ` +
      `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${pageNo + 1} 0 R >>`;
    objs[pageNo + 1] = `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream`;
  });
  objs[2] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pages.length} >>`;

  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let n = 1; n < objs.length; n++) {
    offsets[n] = Buffer.byteLength(out, "latin1");
    out += `${n} 0 obj\n${objs[n]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n`;
  for (let n = 1; n < objs.length; n++) out += `${String(offsets[n]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

export function buildManifestCopyPdf(d: ExceptionLetterData, generatedAt: Date = new Date()): Buffer {
  return renderRows(manifestCopyRows(d, generatedAt));
}

/** The manifest copy as rows, so the exception memo can append it. */
export function manifestCopyRows(d: ExceptionLetterData, generatedAt: Date = new Date()): Row[] {
  const fmt = (iso: string | null) => (iso ? new Date(iso).toISOString().slice(0, 10) : "not signed");
  const rows: Row[] = [
    { text: `Manifest copy: ${d.mtn}`, bold: true, size: 16 },
    {
      text:
        `Prepared by ManifestMate on ${generatedAt.toISOString().slice(0, 10)} from the RCRAInfo e-Manifest record. ` +
        `This is a summary of the data on file, not EPA's printed manifest form.`,
      size: 9,
      gap: 4,
    },
    { text: `Status: ${d.status}${d.shippedDate ? `   Shipped: ${fmt(d.shippedDate)}` : ""}`, gap: 8 },
    { text: "Generator", bold: true, size: 12, gap: 12 },
    { text: `${d.generator.name} (EPA ID ${d.generator.epaSiteId})` },
    ...(d.generator.address ? [{ text: d.generator.address }] : []),
    ...(d.generator.contact ? [{ text: `Contact: ${d.generator.contact}` }] : []),
    { text: `Signed: ${fmt(d.generator.signedAt)}` },
  ];
  d.transporters.forEach((t, i) => {
    rows.push(
      { text: `Transporter ${i + 1}`, bold: true, size: 12, gap: 12 },
      { text: `${t.name} (EPA ID ${t.epaSiteId})` }
    );
    if (t.address) rows.push({ text: t.address });
    if (t.contact) rows.push({ text: `Contact: ${t.contact}` });
    rows.push({ text: `Signed: ${fmt(t.signedAt)}` });
  });
  rows.push(
    { text: "Designated facility", bold: true, size: 12, gap: 12 },
    { text: `${d.facility.name} (EPA ID ${d.facility.epaSiteId})` }
  );
  if (d.facility.address) rows.push({ text: d.facility.address });
  if (d.facility.contact) rows.push({ text: `Contact: ${d.facility.contact}` });
  rows.push({ text: `Signed: ${fmt(d.facility.signedAt)}  (no facility signature on record)`, gap: 0 });
  rows.push({ text: "Waste lines", bold: true, size: 12, gap: 12 });
  if (d.wasteLines.length === 0) rows.push({ text: "None listed." });
  for (const w of d.wasteLines) {
    rows.push({ text: `Line ${w.lineNumber}: ${w.description}`, bold: true, gap: 4 });
    if (w.quantity) rows.push({ text: `Quantity: ${w.quantity}` });
    if (w.dot && w.dot !== w.description) rows.push({ text: `DOT description: ${w.dot}` });
    if (w.wasteCodes) rows.push({ text: `Waste codes: ${w.wasteCodes}` });
  }
  return rows;
}
