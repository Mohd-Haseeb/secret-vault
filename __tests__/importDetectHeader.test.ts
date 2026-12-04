import { detectImportSource, parseCsv } from '../src/import';

describe('parseCsv maxRows', () => {
  it('stops after the requested rows, ignoring blank lines', () => {
    const text = '\n"a,1",b\r\nc,d\ne,f\n';
    expect(parseCsv(text, 1)).toEqual([['a,1', 'b']]);
    expect(parseCsv(text, 2)).toEqual([['a,1', 'b'], ['c', 'd']]);
    expect(parseCsv(text)).toHaveLength(3);
  });

  it('keeps quoted newlines in the header row', () => {
    expect(parseCsv('"x\ny",z\nq,r', 1)).toEqual([['x\ny', 'z']]);
  });
});

describe('detectImportSource on CSV', () => {
  it('detects from the header only', () => {
    const csv = 'name,url,username,password\r\nexample,https://example.com,me,pw\r\n';
    expect(detectImportSource(csv)).toBe('google');
    expect(detectImportSource('﻿title,url,username,password,notes\nx,y,z,w,v')).toBe('apple');
  });
});
