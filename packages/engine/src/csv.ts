/** RFC 4180 CSV parser. Returns rows keyed by lower-cased, trimmed header. */
export function parseCsv(source: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const input = source.replace(/^﻿/, '');

  const endRow = () => {
    row.push(field.replace(/\r$/, ''));
    if (row.some((value) => value !== '')) rows.push(row);
    row = [];
    field = '';
  };

  for (let i = 0; i < input.length; i++) {
    const char = input[i]!;
    if (quoted) {
      if (char === '"' && input[i + 1] === '"') {
        field += '"';
        i++;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n') {
      endRow();
    } else {
      field += char;
    }
  }
  if (field || row.length) endRow();

  const header = rows.shift();
  if (!header) return [];
  const keys = header.map((h) => h.trim().toLowerCase());
  return rows.map((values) => Object.fromEntries(keys.map((key, i) => [key, (values[i] ?? '').trim()])));
}
