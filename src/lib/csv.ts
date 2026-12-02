/**
 * Dependency-free CSV reader for uploaded exports. Handles a UTF-8 BOM, quoted fields with embedded
 * commas/newlines/escaped quotes, CRLF, blank lines, and comma / semicolon / tab delimiters.
 * Each record keeps its 1-based source line so errors can point at the right row of the file.
 */

export type CsvTable = {
  delimiter: string;
  headers: string[];
  /** Data rows (header excluded), each padded to the header width. */
  rows: string[][];
  /** 1-based source line of each data row (the header is usually line 1). */
  lines: number[];
};

/** Pick the delimiter that splits the header line into the most columns (outside quotes). */
export function detectDelimiter(text: string): string {
  const first = text.replace(/^\uFEFF/, "").split(/\r?\n/).find((l) => l.trim() !== "") ?? "";
  let best = ",";
  let bestCount = 0;
  for (const d of [",", ";", "\t", "|"]) {
    let count = 0;
    let inQuotes = false;
    for (const ch of first) {
      if (ch === '"') inQuotes = !inQuotes;
      else if (ch === d && !inQuotes) count++;
    }
    if (count > bestCount) {
      best = d;
      bestCount = count;
    }
  }
  return best;
}

export function parseCsvTable(text: string, delimiter?: string): CsvTable {
  const delim = delimiter ?? detectDelimiter(text);
  const src = text.replace(/^\uFEFF/, "");
  const records: { cells: string[]; line: number }[] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let line = 1;
  let startLine = 1;
  const endRow = () => {
    row.push(field);
    field = "";
    if (row.some((c) => c.trim() !== "")) records.push({ cells: row, line: startLine });
    row = [];
  };

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') inQuotes = false;
      else {
        if (ch === "\n") line++;
        field += ch;
      }
    } else if (ch === '"' && field === "") inQuotes = true;
    else if (ch === delim) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      endRow();
      line++;
      startLine = line;
    } else field += ch;
  }
  if (field !== "" || row.length > 0) endRow();

  if (records.length === 0) return { delimiter: delim, headers: [], rows: [], lines: [] };
  const headers = records[0].cells.map((h) => h.trim());
  const width = headers.length;
  const data = records.slice(1);
  return {
    delimiter: delim,
    headers,
    rows: data.map((r) => {
      const cells = r.cells.map((c) => c.trim());
      while (cells.length < width) cells.push("");
      return cells;
    }),
    lines: data.map((r) => r.line),
  };
}

/** Build a CSV string (used for templates and error reports). Quotes only when needed. */
export function toCsv(rows: (string | number | null | undefined)[][]): string {
  return (
    rows
      .map((r) =>
        r
          .map((v) => {
            const s = v === null || v === undefined ? "" : String(v);
            return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
          })
          .join(","),
      )
      .join("\n") + "\n"
  );
}
