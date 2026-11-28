import { describe, expect, it } from 'vitest';
import { MAX_CSV_BYTES } from '../../src/import/teamsCsv';
import { parseAccountsCsv } from '../../src/import/accountsCsv';

describe('parseAccountsCsv', () => {
  it('reads an Excel export: BOM, CRLF, blank trailing rows, no role column', () => {
    const text = '﻿Team No.,Full name,E-mail\r\n7,Asha Rao,asha@x.test\r\n7,Ben Lee,ben@x.test\r\n,,\r\n,,\r\n';
    expect(parseAccountsCsv(text)).toEqual({
      rows: [
        { row: 2, team: '7', name: 'Asha Rao', email: 'asha@x.test', role: '' },
        { row: 3, team: '7', name: 'Ben Lee', email: 'ben@x.test', role: '' },
      ],
      errors: [], ignoredColumns: [],
    });
  });
  it('maps every role spelling, ignoring case', () => {
    const spell: Array<[string, string]> = [['', ''], ['Member', 'member'], ['STUDENT', 'member'], ['Team manager', 'manager'], ['manager', 'manager'],
      ['Coordinator', 'coordinator'], ['teacher', 'coordinator'], ['Team Coordinator', 'coordinator']];
    const text = 'team,name,email,position\n' + spell.map(([r], i) => `${i + 1},N${i},n${i}@x.test,${r}`).join('\n');
    const out = parseAccountsCsv(text);
    expect(out.errors).toEqual([]);
    expect(out.rows.map((r) => r.role)).toEqual(spell.map(([, role]) => role));
  });
  it('reports an unknown role against its row and drops that row', () => {
    const out = parseAccountsCsv('Team,Name,Email,Role\n1,A,a@x.test,Member\n1,B,b@x.test,Captain\n');
    expect(out.errors).toEqual([{ row: 3, message: 'role must be Member, Team manager or Coordinator.' }]);
    expect(out.rows.map((r) => r.row)).toEqual([2]);
  });
  it('reports a missing required column', () => {
    const out = parseAccountsCsv('Team,Name\n1,A\n');
    expect(out.rows).toEqual([]);
    expect(out.errors).toEqual([{ row: 1, message: 'The file needs an Email column.' }]);
  });
  it('rejects an oversize file and an unreadable one', () => {
    expect(parseAccountsCsv('a'.repeat(MAX_CSV_BYTES + 1)).errors).toEqual([{ row: 0, message: 'Choose a CSV file smaller than 1 MB.' }]);
    expect(parseAccountsCsv('Team,Name,Email\n1,"Asha,a@x.test\n').errors[0]).toMatchObject({ row: 0, message: expect.stringContaining('closing quote') });
    expect(parseAccountsCsv('').errors).toEqual([{ row: 0, message: 'The file is empty.' }]);
  });
  it('keeps quoted names with commas, passes empty cells through and lists ignored columns', () => {
    const out = parseAccountsCsv('Team number,Name,Email address,Notes\n3,"Rao, Asha",asha@x.test,hi\n3,,\n');
    expect(out.rows).toEqual([
      { row: 2, team: '3', name: 'Rao, Asha', email: 'asha@x.test', role: '' },
      { row: 3, team: '3', name: '', email: '', role: '' },
    ]);
    expect(out.ignoredColumns).toEqual(['Notes']);
  });
  it('does not judge teams or addresses', () => {
    expect(parseAccountsCsv('Team,Name,Email\n999,X,not-an-address\n').rows).toEqual([{ row: 2, team: '999', name: 'X', email: 'not-an-address', role: '' }]);
  });
});
