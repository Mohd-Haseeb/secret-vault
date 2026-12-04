export type CsvDelimiter = ',' | ';' | '\t';

/**
 * Picks the delimiter from the first record: the one of `,` `;` tab that occurs
 * most outside quotes (comma on a tie or when none occurs).
 */
export function detectDelimiter(input: string): CsvDelimiter {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const counts: Record<CsvDelimiter, number> = { ',': 0, ';': 0, '\t': 0 };
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === '"') {
      if (inQuotes && text[i + 1] === '"') i += 1;
      else inQuotes = !inQuotes;
    } else if (!inQuotes) {
      if (char === '\n' || char === '\r') break;
      if (char === ',' || char === ';' || char === '\t') counts[char] += 1;
    }
  }
  let best: CsvDelimiter = ',';
  if (counts[';'] > counts[best]) best = ';';
  if (counts['\t'] > counts[best]) best = '\t';
  return best;
}

/**
 * RFC 4180 CSV parser (single pass, no regex backtracking): quoted fields,
 * "" escapes, commas and newlines inside quotes, CRLF / LF / lone CR row
 * ends and a leading UTF-8 BOM. Blank lines are skipped. A stray quote in an
 * unquoted field is kept literally, an unterminated quote runs to the end.
 * `maxRows` stops after that many rows (format detection only needs the header).
 * `delimiter` defaults to a comma; use `detectDelimiter` for `;` / tab exports.
 */
export function parseCsv(input: string, maxRows: number = Infinity, delimiter: CsvDelimiter = ','): string[][] {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let fieldStarted = false;
  const length = text.length;

  const endField = () => {
    row.push(field);
    field = '';
    fieldStarted = false;
  };
  const endRow = () => {
    endField();
    // A line with a single empty field is a blank line.
    if (!(row.length === 1 && row[0] === '')) rows.push(row);
    row = [];
    return rows.length >= maxRows;
  };

  for (let i = 0; i < length; i += 1) {
    const char = text[i];
    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"' && !fieldStarted) {
      inQuotes = true;
      fieldStarted = true;
    } else if (char === delimiter) {
      endField();
    } else if (char === '\n') {
      if (endRow()) return rows;
    } else if (char === '\r') {
      if (text[i + 1] === '\n') i += 1;
      if (endRow()) return rows;
    } else {
      field += char;
      fieldStarted = true;
    }
  }
  if (fieldStarted || field.length > 0 || row.length > 0) endRow();
  return rows;
}
