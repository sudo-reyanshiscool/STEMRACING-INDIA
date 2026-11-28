import type { AccountImportRow } from '../api/team-accounts';
import { MAX_IMPORT_ROWS } from '../api/team-accounts';
import { MAX_CSV_BYTES, records, type CsvProblem, type RecordRow } from './teamsCsv';

export interface AccountsCsvPreview { rows: AccountImportRow[]; errors: CsvProblem[]; ignoredColumns: string[] }
type Column = 'team' | 'name' | 'email' | 'role';

const aliases: Record<string, Column> = {
  teamnumber: 'team', teamno: 'team', team: 'team', number: 'team',
  name: 'name', fullname: 'name', membername: 'name', studentname: 'name',
  email: 'email', emailaddress: 'email', emailid: 'email',
  role: 'role', position: 'role',
};
const roles: Record<string, AccountImportRow['role']> = {
  '': '', member: 'member', student: 'member', teammanager: 'manager', manager: 'manager',
  coordinator: 'coordinator', teacher: 'coordinator', teamcoordinator: 'coordinator',
};
const labels: Record<Column, string> = { team: 'Team number', name: 'Name', email: 'Email', role: 'Role' };
/** Case, spaces and punctuation do not matter: "Team No." and "team no" are the same heading. */
const normal = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Shape problems only: required columns, role spellings, size, readability. Teams and addresses are the server's to judge.
 * Rows keep their spreadsheet row number (the header is row 1) so server messages line up with what Excel shows.
 */
export function parseAccountsCsv(text: string): AccountsCsvPreview {
  const result: AccountsCsvPreview = { rows: [], errors: [], ignoredColumns: [] };
  const error = (row: number, message: string) => { result.errors.push({ row, message }); };
  if (text.length > MAX_CSV_BYTES) { error(0, 'Choose a CSV file smaller than 1 MB.'); return result; }
  let all: RecordRow[];
  try { all = records(text, MAX_IMPORT_ROWS + 1, `Import at most ${MAX_IMPORT_ROWS} rows at a time.`); } catch (e) { error(0, (e as Error).message); return result; }
  if (!all.length) { error(0, 'The file is empty.'); return result; }
  const [header, ...body] = all;
  const at: Partial<Record<Column, number>> = {};
  header.cells.forEach((cell, i) => {
    const key = Object.hasOwn(aliases, normal(cell)) ? aliases[normal(cell)] : undefined;
    if (!key) { if (cell.trim()) result.ignoredColumns.push(cell.trim()); return; }
    if (at[key] !== undefined) error(header.row, `More than one column is ${labels[key]}. Keep just one.`);
    else at[key] = i;
  });
  const missing = (['team', 'name', 'email'] as const).filter((k) => at[k] === undefined);
  for (const k of missing) error(header.row, `The file needs ${k === 'email' ? 'an' : 'a'} ${labels[k]} column.`);
  if (result.errors.length) return result;
  for (const { row, cells } of body) {
    const cell = (k: Column) => (at[k] === undefined ? '' : (cells[at[k]!] ?? '').trim());
    const spelled = cell('role').toLowerCase().replace(/\s+/g, '');
    const role = Object.hasOwn(roles, spelled) ? roles[spelled] : undefined;
    if (role === undefined) { error(row, 'role must be Member, Team manager or Coordinator.'); continue; }
    result.rows.push({ row, team: cell('team'), name: cell('name'), email: cell('email'), role });
  }
  if (!body.length) error(0, 'The file has headings but no people.');
  return result;
}
