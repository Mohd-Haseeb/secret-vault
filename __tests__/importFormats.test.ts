import {
  detectImportSource,
  ImportError,
  parseImportText,
  planImport,
  websitesFromUrls,
  normalizeTotpInput,
  prepareImport,
} from '../src/import';
import { SecretSummary } from '../src/types';

jest.mock('expo-crypto', () => require('./support/expoCryptoMock'));

const TOTP = 'JBSWY3DPEHPK3PXP';

function summary(over: Partial<SecretSummary>): SecretSummary {
  return {
    id: 'x',
    label: 'Existing',
    tags: [],
    pinned: false,
    createdAt: '2020-01-01T00:00:00Z',
    updatedAt: '2020-01-01T00:00:00Z',
    ...over,
  };
}

describe('detection', () => {
  const cases: [string, string, string][] = [
    ['google', 'name,url,username,password,note\n', 'google'],
    ['google old', 'name,url,username,password\n', 'google'],
    ['apple', 'Title,URL,Username,Password,Notes,OTPAuth\n', 'apple'],
    ['bitwarden csv', 'folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n', 'bitwarden'],
    ['bitwarden json', '{"encrypted":false,"items":[]}', 'bitwarden'],
    ['1password', 'Title,Url,Username,Password,OTPAuth,Favorite,Archived,Tags,Notes\n', 'onepassword'],
    ['lastpass', 'url,username,password,totp,extra,name,grouping,fav\n', 'lastpass'],
    ['keepass', '"Group","Title","Username","Password","URL","Notes"\n', 'keepass'],
    ['proton', 'type,name,url,email,username,password,note,totp,createTime,modifyTime,vault\n', 'proton'],
    ['generic', 'Website,Login,Pass\n', 'generic'],
  ];
  it.each(cases)('%s', (_n, text, expected) => {
    expect(detectImportSource(text)).toBe(expected);
  });
  it('returns null for unknown files and throws for encrypted Bitwarden', () => {
    expect(detectImportSource('foo,bar\n1,2')).toBeNull();
    expect(() => detectImportSource('{"encrypted":true,"data":"x"}')).toThrow(ImportError);
    try {
      parseImportText('{"encrypted":true}');
    } catch (e) {
      expect((e as ImportError).code).toBe('encrypted');
    }
  });
  it('rejects empty and unrecognised input', () => {
    expect(() => parseImportText('  ')).toThrow(/empty/i);
    expect(() => parseImportText('foo,bar\n1,2')).toThrow(ImportError);
  });
  it('lets a chosen source override detection', () => {
    const parsed = parseImportText('foo,password\nGitHub,pw1\n', 'generic');
    expect(parsed.items).toHaveLength(1);
  });
});

describe('mapping', () => {
  it('google: label, host, username, password, note', () => {
    const { items } = parseImportText(
      'name,url,username,password,note\n"Git, Hub",https://www.github.com/login,me@x.com,pw1,"a\nb"\n',
    );
    expect(items[0]).toMatchObject({ kind: 'login', label: 'Git, Hub', username: 'me@x.com', secret: 'pw1', notes: 'a\nb' });
    expect(websitesFromUrls(items[0].urls)).toEqual(['github.com']);
  });
  it('android:// URIs become package names', () => {
    expect(websitesFromUrls('android://Ab/c+d==@com.example.app/')).toEqual(['com.example.app']);
    expect(websitesFromUrls('android://hash@com.a.b/ https://x.com')).toEqual(['com.a.b', 'x.com']);
  });
  it('apple with otpauth', () => {
    const { items } = parseImportText(
      `Title,URL,Username,Password,Notes,OTPAuth\nSite,example.com,u,p,,otpauth://totp/Site:u?secret=${TOTP}&issuer=Site\n`,
    );
    expect(items[0].totp).toContain(`secret=${TOTP}`);
  });
  it('bare base32 totp gets an otpauth URI; invalid is counted', () => {
    expect(normalizeTotpInput('jbsw y3dp ehpk 3pxp', 'Site', 'me')).toMatch(/^otpauth:\/\/totp\/Site:me\?secret=JBSWY3DPEHPK3PXP/);
    expect(normalizeTotpInput('otpauth://hotp/x?secret=' + TOTP)).toBeNull();
    const parsed = parseImportText(`Title,URL,Username,Password,Notes,OTPAuth\nA,a.com,u,p,,steam://xx\n`);
    expect(parsed.invalidTotp).toBe(1);
    expect(parsed.items[0].totp).toBe('');
  });
  it('bitwarden json: logins, notes, cards, identities, folders, favourites, fields', () => {
    const json = JSON.stringify({
      encrypted: false,
      folders: [{ id: 'f1', name: 'Work' }],
      items: [
        { type: 1, name: 'GH', folderId: 'f1', favorite: true, notes: 'n', login: { username: 'u', password: 'p', totp: TOTP, uris: [{ uri: 'https://github.com' }, { uri: 'android://h@com.gh.app/' }] }, fields: [{ name: 'pin', value: '1', type: 0 }, { name: 'sec', value: 'z', type: 1 }] },
        { type: 2, name: 'Note', notes: 'body' },
        { type: 3, name: 'Visa', card: { cardholderName: 'Me', number: '4111 1111', expMonth: '3', expYear: '2030', code: '123', brand: 'Visa' } },
        { type: 4, name: 'Me', identity: {} },
        { type: 1, name: 'Empty', login: { username: 'u' } },
      ],
    });
    const parsed = parseImportText(json);
    expect(parsed.skipped).toEqual({ identity: 1, unsupported: 0, empty: 1 });
    expect(parsed.droppedFields).toBe(0);
    const { plan } = prepareImport(json, []);
    const [login, note, card] = plan.toSave;
    expect(login.pinned).toBe(true);
    expect(login.draft).toMatchObject({ kind: 'login', collection: 'Work', username: 'u', websites: 'github.com com.gh.app' });
    expect(login.draft.notes).toBe('n\npin: 1');
    expect(login.draft.notes).not.toContain('z');
    expect(login.draft.secretFields).toContainEqual(
      expect.objectContaining({ label: 'sec', value: 'z' }),
    );
    expect(note.draft).toMatchObject({ kind: 'note', secret: 'body', notes: '' });
    expect(card.draft).toMatchObject({ kind: 'card', secret: '4111 1111' });
    expect(card.draft.fields.find((f) => f.key === 'expiry')?.value).toBe('03/30');
    expect(card.draft.fields.find((f) => f.key === 'holder')?.value).toBe('Me');
    expect(card.draft.secretFields.find((f) => f.key === 'cvv')?.value).toBe('123');
  });
  it('bitwarden csv', () => {
    const csv = 'folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\nWork,1,login,GH,,,0,https://github.com,u,p,\n,,note,N,text,,0,,,,\n,,identity,I,,,0,,,,\n';
    const parsed = parseImportText(csv);
    expect(parsed.items.map((i) => i.kind)).toEqual(['login', 'note']);
    expect(parsed.items[0]).toMatchObject({ folder: 'Work', favorite: true });
    expect(parsed.items[1].secret).toBe('text');
    expect(parsed.skipped.identity).toBe(1);
  });
  it('1password tags and favourites', () => {
    const { items } = parseImportText('Title,Url,Username,Password,OTPAuth,Favorite,Archived,Tags,Notes\nSite,https://s.com,u,p,,true,false,"a;b",hi\n');
    expect(items[0]).toMatchObject({ tags: ['a', 'b'], favorite: true, notes: 'hi' });
  });
  it('lastpass secure notes and groups', () => {
    const { items } = parseImportText('url,username,password,totp,extra,name,grouping,fav\nhttp://sn,,,,"secret text",My note,Personal,0\nhttps://a.com,u,p,,,A,Shopping,1\n');
    expect(items[0]).toMatchObject({ kind: 'note', secret: 'secret text', label: 'My note', folder: 'Personal' });
    expect(items[1]).toMatchObject({ kind: 'login', folder: 'Shopping', favorite: true });
  });
  it('keepass', () => {
    const { items } = parseImportText('"Group","Title","Username","Password","URL","Notes"\n"Root/Web","T","u","p","https://k.org","n"\n');
    expect(items[0]).toMatchObject({ folder: 'Root/Web', label: 'T', secret: 'p' });
  });
  it('proton: email fallback, notes, unsupported types', () => {
    const csv = 'type,name,url,email,username,password,note,totp,createTime,modifyTime,vault\nlogin,P,https://p.me,e@x.com,,pw,,,0,0,Personal\nnote,N,,,,,body,,0,0,Personal\ncreditCard,C,,,,,,,0,0,Personal\n';
    const parsed = parseImportText(csv);
    expect(parsed.items[0]).toMatchObject({ username: 'e@x.com', folder: 'Personal' });
    expect(parsed.items[1]).toMatchObject({ kind: 'note', secret: 'body' });
    expect(parsed.skipped.unsupported).toBe(1);
  });
  it('skips entries with no password or note and falls back for labels', () => {
    const parsed = parseImportText('name,url,username,password\n,https://www.foo.org/x,u,pw\n,,,\nA,a.com,u,\n');
    expect(parsed.skipped.empty).toBe(1);
    const { plan } = prepareImport('name,url,username,password\n,https://www.foo.org/x,u,pw\n,,u,pw2\n', []);
    expect(plan.toSave.map((p) => p.draft.label)).toEqual(['foo.org', 'Imported login']);
  });
});

describe('duplicates and labels', () => {
  const csv = 'name,url,username,password\nGH,https://github.com,Me@x.com,p1\nGH2,https://github.com,other,p2\nGH,https://github.com,Me@x.com,p1\nGH,https://gitlab.com,third,p3\nNoSite,,u,p\n';
  it('skips vault duplicates (case-insensitive username) and in-file duplicates', () => {
    const existing = [summary({ id: '1', label: 'Github', kind: 'login', username: ' me@X.com', websites: ['github.com'] })];
    const { plan, preview } = prepareImport(csv, existing);
    expect(plan.duplicates).toBe(2); // vault dup + in-file dup (same site/user/password)
    expect(preview.logins).toBe(3);
    expect(preview.importable).toBe(3);
  });
  it('matches label + username when there are no websites', () => {
    const existing = [summary({ label: 'NoSite', kind: 'login', username: 'U' })];
    const { plan } = prepareImport(csv, existing);
    expect(plan.toSave.some((p) => p.draft.label.startsWith('NoSite'))).toBe(false);
  });
  it('suffixes taken labels with (2), (3)', () => {
    const existing = [summary({ label: 'GH', kind: 'login', username: 'z', websites: ['zzz.com'] })];
    const parsed = parseImportText('name,url,username,password\nGH,a.com,a,p\nGH,b.com,b,p\n');
    const plan = planImport(parsed, existing);
    expect(plan.toSave.map((p) => p.draft.label)).toEqual(['GH (2)', 'GH (3)']);
    expect(plan.renamed).toBe(2);
  });
  it('same site and user with a different password in the file is kept', () => {
    const parsed = parseImportText('name,url,username,password\nA,a.com,u,p1\nB,a.com,u,p2\n');
    expect(planImport(parsed, []).toSave).toHaveLength(2);
  });
  it('does not mix kinds: a note is not a duplicate of a login', () => {
    const existing = [summary({ label: 'N', kind: 'login', username: 'u', websites: ['n.com'] })];
    const parsed = parseImportText('{"items":[{"type":2,"name":"N","notes":"x"}]}');
    expect(planImport(parsed, existing).toSave).toHaveLength(1);
    const again = planImport(parsed, [summary({ label: 'n', kind: 'note' })]);
    expect(again.duplicates).toBe(1);
  });
});
