import Papa from 'papaparse';
import { mapStatement } from '@shared/statement.js';

export function parseStatement(text) {
  const { data, meta } = Papa.parse(text.trim(), { header: true, skipEmptyLines: true, transformHeader: (h) => h.trim() });
  return mapStatement({ fields: meta.fields, rows: data });
}
