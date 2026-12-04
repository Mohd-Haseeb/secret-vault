import { parseCsv } from '../src/import/csv';

describe('parseCsv', () => {
  it('parses plain rows with LF, CRLF and lone CR', () => {
    expect(parseCsv('a,b\n1,2\r\n3,4\r5,6')).toEqual([['a', 'b'], ['1', '2'], ['3', '4'], ['5', '6']]);
  });
  it('handles quotes, escaped quotes, commas and newlines inside quotes', () => {
    expect(parseCsv('a,b\n"x,1","say ""hi""\nline2"\n')).toEqual([
      ['a', 'b'],
      ['x,1', 'say "hi"\nline2'],
    ]);
  });
  it('strips a UTF-8 BOM and skips blank lines, keeps empty fields', () => {
    expect(parseCsv('﻿a,b,c\n\n1,,3\n,,\n')).toEqual([['a', 'b', 'c'], ['1', '', '3'], ['', '', '']]);
  });
  it('keeps an empty quoted field and tolerates an unterminated quote', () => {
    expect(parseCsv('a,""\n"b')).toEqual([['a', ''], ['b']]);
    expect(parseCsv('')).toEqual([]);
  });
  it('keeps a stray quote in an unquoted field', () => {
    expect(parseCsv('ab"c,d')).toEqual([['ab"c', 'd']]);
  });
});

describe('detectDelimiter', () => {
  const { detectDelimiter } = require('../src/import/csv');
  const { detectImportSource, parseImportText } = require('../src/import');

  it('defaults to comma', () => {
    expect(detectDelimiter('')).toBe(',');
    expect(detectDelimiter('abc\nx;y;z')).toBe(',');
    expect(detectDelimiter('name,url;x')).toBe(',');
  });
  it('detects semicolon and tab', () => {
    expect(detectDelimiter('name;url;password\n')).toBe(';');
    expect(detectDelimiter('name\turl\tpassword\n')).toBe('\t');
  });
  it('ignores delimiters inside quotes', () => {
    expect(detectDelimiter('"a;b;c;d",url,password\n')).toBe(',');
  });
  it('parses a semicolon file with BOM', () => {
    const text = '﻿name;url;username;password\nGitHub;https://github.com;me;"p;w"\n';
    expect(detectImportSource(text)).toBe('google');
    const parsed = parseImportText(text);
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0].secret).toBe('p;w');
    expect(parsed.items[0].username).toBe('me');
  });
  it('parses a tab file', () => {
    const parsed = parseImportText('name\turl\tusername\tpassword\nGH\thttps://github.com\tme\tpw\n');
    expect(parsed.items[0].secret).toBe('pw');
  });
  it('keeps comma files with semicolons in quoted values intact', () => {
    const parsed = parseImportText('name,url,username,password\n"a;b",https://x.com,me,"p;w;1"\n');
    expect(parsed.items[0].label).toBe('a;b');
    expect(parsed.items[0].secret).toBe('p;w;1');
  });
});
