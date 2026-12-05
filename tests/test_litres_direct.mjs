import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync('ybx.crosspoint-plugin/plugin.js', 'utf8');

function slice(begin, end) {
  const a = source.indexOf(begin);
  const b = source.indexOf(end, a);
  assert.ok(a > 0 && b > a, `plugin.js must ship ${begin.trim()}`);
  return source.slice(a, b);
}

// The mirror wrapper, the host pairs and the download-failure rule are part of
// the harness on purpose: LitRes traffic has to prove it never passes through
// the YBX rewrite, and the fallback has to prove it uses the real gate.
const code = slice('  const mirrorRequest =', '  const deviceApi = api;')
  + slice('  const deviceApi = api;', '  const UPDATE_URL')
  + slice('  const downloadFailed = (result) =>', '  // Same-origin листинг')
  + slice('  const DEVICE_HOST_PAIRS = [', '  function rewriteDeviceHosts')
  + slice('  // ── Прямая загрузка ЛитРес', '  // ── Экран сна: слот')
  + `
globalThis.exposed = {
  actions, session: litresSession, files: litresFileList, pick: litresPickFile,
  url: litresDownloadUrl, path: litresSdPath, direct: litresDirectDownload,
  server: ybxServerDownload, art: litresArtId, shelf: litresShelfHint,
  isLitresUrl, download: downloadLitresBook, choose: mirrorRequest.choice,
};`;

const SID = 'sid-SECRET-4711';
const DEVICE = {
  download: {
    url: 'https://my.ybx.app/api/v1/crosspoint/books/{id}/download?v=1.7.2',
    method: 'GET',
    headers: { Authorization: 'Bearer {token}' },
    dest_dir: '/books/ybx',
  },
};
const CREDS = { access_token: 'cp_test', device_id: 'dev-4711', device_key: 'devicekey9' };
const BOOK = { id: 'litres--4711', title: 'Темная башня. Стрелец' };
const SESSION_PATH = '/api/v1/devices/dev-4711/connectors/litres/session';

const sessionBody = (overrides = {}) => JSON.stringify({
  provider: 'litres', sid: SID, app_id: '115', client_host: 'www.litres.ru',
  api_base: 'https://api.litres.ru/foundation/api',
  download_base: 'https://www.litres.ru/download_book',
  ...overrides,
});
const purchasedFiles = JSON.stringify({ payload: { data: [
  { id: 900, filename: 'cover.jpg', extension: 'jpeg', is_additional: true },
  { id: 901, filename: 'Темная башня.Стрелец.ios.epub', extension: 'epub', is_additional: false },
  { id: 902, filename: 'Темная башня.Стрелец.epub', extension: 'epub', is_additional: false },
  { id: 903, filename: 'Темная башня.Стрелец.fb3', extension: 'fb3', is_additional: false },
] } });
const groupedFiles = JSON.stringify({ payload: { data: [
  { title: 'Аудио', files: [{ id: 700, filename: 'Темная башня.mp3', extension: 'mp3', type: 'audio' }] },
  { title: 'Файлы', files: [
    { id: 777, filename: 'Темная башня.ios.epub', extension: 'epub', is_additional: true },
    { id: 778, filename: 'Темная башня.fb3', extension: 'fb3', is_additional: false },
    { id: 779, filename: 'Темная башня.epub', extension: 'epub', is_additional: false },
  ] },
] } });

function harness({ responses = {}, choose = 'auto', fetchToSd = true } = {}) {
  const calls = [];
  const actions = {};
  const answer = (url) => {
    if (url.includes('/connectors/litres/session')) return responses.session ?? { status: 200, body: sessionBody() };
    if (url.includes('/files/grouped')) return responses.grouped ?? { status: 200, body: groupedFiles };
    if (url.includes('/arts/')) return responses.files ?? { status: 200, body: purchasedFiles };
    if (url.includes('/download_book_subscr')) return responses.subscr ?? { status: 200, bytes: 20480, complete: true };
    if (url.includes('catalit_download_book')) return responses.catalit ?? { status: 200, bytes: 10240, complete: true };
    if (url.includes('/api/v1/crosspoint/books/')) return responses.server ?? { status: 200, bytes: 4096, complete: true };
    return { status: 404, body: '' };
  };
  const send = (kind, rest) => {
    calls.push({ kind, ...rest });
    const result = answer(rest.url);
    if (result instanceof Error) throw result;
    return result;
  };
  const deviceApi = {
    relay: async (method, url, headers, body) =>
      send('relay', { method, url, headers: { ...headers }, body }),
    registerAction: (name, handler) => { actions[name] = handler; },
  };
  if (fetchToSd) {
    deviceApi.fetchToSd = async (url, path, headers) =>
      send('fetch', { url, path, headers: { ...headers } });
  }
  const context = vm.createContext({
    api: deviceApi, actions, URL, Map, Date, JSON, Error,
    b64: (text) => Buffer.from(text, 'utf8').toString('base64'),
    API: 'https://my.ybx.app',
    token: { access_token: CREDS.access_token },
    readSleepDevice: async () => responses.device ?? DEVICE,
    readPluginToken: async () => CREDS,
    message: () => {},
  });
  vm.runInContext(code, context);
  context.exposed.choose(choose);
  const hostOf = (call) => new URL(call.url).hostname;
  return { calls, actions, hostOf, byHost: (host) => calls.filter((call) => hostOf(call) === host),
    litres: context.exposed };
}

test('the session is asked of the paired YBX origin with the device key', async () => {
  const h = harness();
  const session = await h.litres.session(CREDS);
  assert.equal(session.sid, SID);
  assert.equal(session.apiBase, 'https://api.litres.ru/foundation/api');
  assert.equal(session.appId, '115');
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].url, 'https://my.ybx.app' + SESSION_PATH);
  assert.equal(h.calls[0].method, 'GET');
  assert.equal(Buffer.from(h.calls[0].headers.Authorization.slice(6), 'base64').toString(),
    'dev-4711:devicekey9');
  assert.equal(h.calls[0].headers.Cookie, undefined);
});

test('without a device key there is no session request at all', async () => {
  for (const credentials of [null, {}, { device_id: 'dev-4711' }, { device_key: 'k' },
    { device_id: 'dev/../x', device_key: 'k' }, { device_id: '', device_key: '' }]) {
    const h = harness();
    assert.equal(await h.litres.session(credentials), null, JSON.stringify(credentials));
    assert.equal(h.calls.length, 0, JSON.stringify(credentials));
  }
});

test('401, 403, 404 and a transport failure on the session stay silent', async () => {
  const answers = [{ status: 401, body: '{}' }, { status: 403, body: '{"detail":"только по HTTPS"}' },
    { status: 404, body: '{"detail":"Источник не подключён"}' }, { status: 0, body: '' },
    new Error('relay failed'), { status: 200, body: 'not json' },
    { status: 200, body: '{"provider":"litres","sid":""}' },
    { status: 200, body: '{"provider":"wb","sid":"' + SID + '"}' }];
  for (const session of answers) {
    const h = harness({ responses: { session } });
    assert.equal(await h.litres.session(CREDS), null, String(session.status ?? 'throw'));
    const result = await h.litres.download(BOOK, { device: DEVICE, credentials: CREDS });
    assert.equal(result.ok, true);
    assert.equal(result.via, 'ybx');
    assert.equal(result.fallback, 'сессия недоступна');
    assert.equal(h.byHost('api.litres.ru').length, 0);
  }
});

test('a session that names a non-HTTPS or foreign base is refused', async () => {
  const refusals = [
    ['plain http api', { api_base: 'http://api.litres.ru/foundation/api' }],
    ['port in api', { api_base: 'https://api.litres.ru:8443/foundation/api' }],
    ['escape in api path', { api_base: 'https://api.litres.ru/foundation/api/../../' }],
    ['foreign api host', { api_base: 'https://attacker.example/foundation/api' }],
    ['credentials in api', { api_base: 'https://user:pass@api.litres.ru/foundation/api' }],
    ['plain http download', { download_base: 'http://www.litres.ru/download_book' }],
    ['foreign download host', { download_base: 'https://download.litres.ru/books' }],
    ['suffix trick', { download_base: 'https://www.litres.ru.evil.example/download_book' }],
    ['port in download', { download_base: 'https://www.litres.ru:8443/download_book' }],
    ['foreign client host', { client_host: 'attacker.example' }],
    ['non numeric app id', { app_id: 'javascript:1' }],
  ];
  for (const [label, overrides] of refusals) {
    const h = harness({ responses: { session: { status: 200, body: sessionBody(overrides) } } });
    assert.equal(await h.litres.session(CREDS), null, label);
    assert.equal(h.calls.length, 1, label);
  }
});

test('a purchased book downloads through the Catalit form', async () => {
  const h = harness();
  const result = await h.litres.download(BOOK, { device: DEVICE, credentials: CREDS });
  assert.equal(result.ok, true);
  assert.equal(result.via, 'litres');
  assert.equal(result.subscription, false);
  assert.equal(result.format, 'epub');
  assert.deepEqual(h.calls.map((call) => call.url), [
    'https://my.ybx.app' + SESSION_PATH,
    'https://api.litres.ru/foundation/api/arts/4711/files',
    'https://catalit.litres.ru/pages/catalit_download_book/?art=4711&type=epub',
  ]);
  const fetched = h.byHost('catalit.litres.ru')[0];
  assert.equal(fetched.path, '/books/ybx/litres--4711 - Темная башня. Стрелец.epub');
  assert.deepEqual(fetched.headers, { Cookie: `SID=${SID}` });
});

test('a subscription book keeps the name up to the first dot in the storefront path', async () => {
  const h = harness();
  const result = await h.litres.download({ ...BOOK, subscription: true },
    { device: DEVICE, credentials: CREDS });
  assert.equal(result.ok, true);
  assert.equal(result.subscription, true);
  assert.deepEqual(h.calls.map((call) => call.url), [
    'https://my.ybx.app' + SESSION_PATH,
    'https://api.litres.ru/foundation/api/arts/4711/files/grouped',
    'https://www.litres.ru/download_book_subscr/4711/779/'
      + encodeURIComponent('Темная башня') + '.epub',
  ]);
  assert.deepEqual(h.byHost('www.litres.ru')[0].headers, { Cookie: `SID=${SID}` });
});

test('grouped and flat answers are flattened, and only the main file is chosen', async () => {
  const h = harness();
  const session = { sid: SID, apiBase: 'https://api.litres.ru/foundation/api',
    appId: '115', clientHost: 'www.litres.ru' };
  // Полка выбирается по списку: купленное — /files, подписка — /files/grouped.
  assert.deepEqual({ ...h.litres.pick(await h.litres.files('4711', session, false)) },
    { format: 'epub', stem: 'Темная башня', id: 902 });
  assert.deepEqual({ ...h.litres.pick(await h.litres.files('4711', session, true)) },
    { format: 'epub', stem: 'Темная башня', id: 779 });
  const flat = h.calls[0];
  assert.equal(flat.headers['Session-Id'], SID);
  assert.equal(flat.headers.Cookie, undefined);
  assert.equal(flat.headers['App-Id'], '115');
  assert.equal(flat.headers['Client-Host'], 'www.litres.ru');
  assert.equal(flat.headers['Ui-Language-Code'], 'ru');
  assert.equal(flat.headers.Accept, 'application/json');
  const grouped = h.calls[1];
  assert.equal(grouped.headers.Cookie, `SID=${SID}`);
  assert.equal(grouped.headers['Session-Id'], undefined);
  assert.equal(h.litres.pick([{ extension: 'epub', filename: 'book.epub', is_additional: true }]), null);
  assert.equal(h.litres.pick([{ extension: 'epub', filename: 'book.ios.epub' }]), null);
  assert.equal(h.litres.pick([{ extension: 'mp3', filename: 'book.mp3' }]), null);
  assert.equal(h.litres.pick([{ extension: 'fb3', filename: 'book.fb3', type: 'AudioBook' }]), null);
  assert.equal(h.litres.pick([]), null);
  assert.deepEqual({ ...h.litres.pick([{ extension: 'fb3', filename: 'book.fb3' }]) },
    { format: 'fb3', stem: 'book', id: undefined });
});

test('the SID travels in headers only — never in a URL, a path or a result', async () => {
  const cases = [
    [BOOK, 'files', [SID, `SID=${SID}`]],
    [{ ...BOOK, subscription: true }, 'grouped', [`SID=${SID}`, `SID=${SID}`]],
  ];
  for (const [record, kind, credentialHeaders] of cases) {
    const h = harness();
    const result = await h.litres.download(record, { device: DEVICE, credentials: CREDS });
    assert.equal(result.ok, true);
    for (const call of h.calls) {
      assert.ok(!call.url.includes(SID), call.url);
      if (call.path) assert.ok(!call.path.includes(SID), call.path);
      if (call.body) assert.ok(!String(call.body).includes(SID), String(call.body));
    }
    assert.equal(JSON.stringify(result).includes(SID), false);
    assert.equal(JSON.stringify(h.calls.map(({ headers, ...rest }) => rest)).includes(SID), false);
    const credential = h.calls.flatMap((call) => Object.entries(call.headers)
      .filter(([name]) => /^(cookie|session-id)$/i.test(name)).map(([, value]) => value));
    assert.deepEqual(credential, credentialHeaders, kind);
    const listing = kind === 'files' ? '/arts/4711/files' : '/arts/4711/files/grouped';
    assert.equal(h.calls.filter((call) => call.url.endsWith(listing)).length, 1);
  }
});

test('LitRes hosts are never rewritten onto the YBX mirrors', async () => {
  for (const [choice, ybxHost] of [['auto', 'my.ybx.app'], ['eu', 'emy.ybx.app'], ['pt', 'pmy.ybx.app']]) {
    const h = harness({ choose: choice });
    const result = await h.litres.download({ ...BOOK, subscription: true },
      { device: DEVICE, credentials: CREDS });
    assert.equal(result.ok, true, choice);
    assert.deepEqual([...new Set(h.calls.map((call) => h.hostOf(call)))],
      [ybxHost, 'api.litres.ru', 'www.litres.ru'], choice);
    for (const call of h.calls.filter((call) => /\.litres\.ru$/.test(h.hostOf(call)))) {
      assert.equal(call.url.includes('ybx.app'), false, call.url);
    }
  }
});

test('401, 403, 404, transport and empty answers fall back to the YBX server URL', async () => {
  const failures = [
    { files: { status: 403, body: '{"error":"PermissionMissing"}' },
      grouped: { status: 403, body: '{"error":"PermissionMissing"}' } },
    { files: { status: 401, body: '{}' }, grouped: { status: 200, body: '{}' } },
    { files: { status: 302, body: '', headers: { location: 'https://attacker.example/x' } },
      grouped: { status: 200, body: '{}' } },
    { catalit: new Error('transport failure') },
    { catalit: { status: -1, error: 'transport failure' } },
    { catalit: { status: 200, bytes: 0, complete: true } },
    { catalit: { status: 200, bytes: 900, complete: false } },
    { catalit: { status: 502, error: 'relay failed' } },
    { files: { status: 200, body: 'not json' }, grouped: { status: 200, body: '{}' } },
  ];
  for (const responses of failures) {
    const h = harness({ responses });
    const result = await h.litres.download(BOOK, { device: DEVICE, credentials: CREDS });
    assert.equal(result.ok, true, JSON.stringify(responses));
    assert.equal(result.via, 'ybx');
    assert.equal(typeof result.fallback, 'string');
    const server = h.byHost('my.ybx.app').at(-1);
    assert.equal(server.kind, 'fetch');
    assert.equal(server.url, 'https://my.ybx.app/api/v1/crosspoint/books/litres--4711/download?v=1.7.2');
    assert.deepEqual(server.headers, { Authorization: 'Bearer cp_test' });
    assert.equal(server.path, '/books/ybx/litres--4711 - Темная башня. Стрелец.epub');
    const wire = h.calls.map((call) => `${call.url}${call.path || ''}${call.body || ''}`).join('|');
    assert.ok(!wire.includes(SID), JSON.stringify(responses));
  }
});

test('one shelf answer is enough: no second file is fetched after a refusal', async () => {
  const h = harness({ responses: { files: { status: 200, body: '{"payload":{"data":[]}}' },
    grouped: { status: 403, body: '{"error":"PermissionMissing"}' } } });
  const result = await h.litres.download(BOOK, { device: DEVICE, credentials: CREDS });
  assert.equal(result.via, 'ybx');
  assert.equal(result.fallback, 'нет подходящего файла');
  assert.deepEqual(h.calls.filter((call) => call.url.includes('/arts/')).map((call) => call.url), [
    'https://api.litres.ru/foundation/api/arts/4711/files',
    'https://api.litres.ru/foundation/api/arts/4711/files/grouped',
  ]);
  assert.equal(h.calls.filter((call) => call.kind === 'fetch'
    && /\.litres\.ru$/.test(h.hostOf(call))).length, 0);
});

test('a failed download is not retried on the other shelf', async () => {
  const h = harness({ responses: { catalit: { status: 403, error: 'http status' } } });
  const result = await h.litres.download(BOOK, { device: DEVICE, credentials: CREDS });
  assert.equal(result.via, 'ybx');
  assert.match(result.fallback, /HTTP 403/);
  assert.deepEqual(h.calls.filter((call) => call.url.includes('/arts/')).map((call) => call.url),
    ['https://api.litres.ru/foundation/api/arts/4711/files']);
});

test('without fetchToSd nothing is requested from LitRes', async () => {
  const h = harness({ fetchToSd: false });
  const result = await h.litres.download(BOOK, { device: DEVICE, credentials: CREDS });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'нет fetchToSd');
  assert.deepEqual(h.calls, []);
});

test('the fallback refuses a template it cannot fill or a host it does not own', async () => {
  const cases = [
    ['unfilled template', 'https://my.ybx.app/api/v1/crosspoint/books/{id}/{title}/download?v=1.7.2',
      'адрес YBX не заполнен'],
    ['foreign host', 'https://attacker.example/api/v1/crosspoint/books/{id}/download?v=1.7.2',
      'адрес YBX не из пары зеркал'],
    ['plain http', 'http://my.ybx.app/api/v1/crosspoint/books/{id}/download?v=1.7.2',
      'адрес YBX не из пары зеркал'],
    ['other path', 'https://my.ybx.app/api/v1/books/{id}/download?v=1.7.2',
      'адрес YBX не из пары зеркал'],
    ['userinfo', 'https://u:p@my.ybx.app/api/v1/crosspoint/books/{id}/download?v=1.7.2',
      'адрес YBX не из пары зеркал'],
  ];
  for (const [label, url, reason] of cases) {
    const h = harness();
    const result = await h.litres.server(BOOK, {
      token: 'cp_test', device: { download: { ...DEVICE.download, url } },
    });
    assert.equal(result.ok, false, label);
    assert.equal(result.reason, reason, label);
    assert.equal(h.calls.length, 0, label);
  }
  const noKey = harness();
  assert.equal((await noKey.litres.server(BOOK, { device: DEVICE, token: '' })).reason,
    'нет ключа плагина');
  const noTemplate = harness();
  assert.equal((await noTemplate.litres.server(BOOK, { device: {}, token: 'cp_test' })).reason,
    'нет адреса YBX');
});

test('download names stay inside the reader folder and carry no credential', () => {
  const h = harness();
  assert.equal(h.litres.path('/books/ybx', BOOK, 'epub'),
    '/books/ybx/litres--4711 - Темная башня. Стрелец.epub');
  const hostile = h.litres.path('/books/ybx',
    { id: 'litres--4711', title: '../../etc/passwd SID=leak|x' }, 'epub');
  const name = hostile.slice('/books/ybx/'.length);
  assert.ok(hostile.startsWith('/books/ybx/'), hostile);
  assert.doesNotMatch(name, /[/\\]|\.\.|=/, name);
  assert.ok(name.endsWith('.epub'), name);
  assert.equal(h.litres.path('/books/../etc', BOOK, 'epub'), null);
  assert.equal(h.litres.path('/books/ybx', {}, 'epub'), null);
  assert.equal(h.litres.path('/books/ybx', { id: 'litres--7' }, 'fb3'), '/books/ybx/litres--7.fb3');
});

test('only litres-- records with a numeric art id take the direct path', async () => {
  const h = harness();
  assert.equal(h.litres.art('litres--4711'), '4711');
  assert.equal(h.litres.art('litres--4711/../../x'), null);
  assert.equal(h.litres.art('litres--'), null);
  assert.equal(h.litres.art('4711'), null);
  assert.equal(h.litres.art('wb--8832'), null);
  assert.equal(h.litres.art(undefined), null);
  assert.equal(h.litres.isLitresUrl('https://www.litres.ru/x'), true);
  assert.equal(h.litres.isLitresUrl('http://www.litres.ru/x'), false);
  assert.equal(h.litres.isLitresUrl('https://litres.ru/x'), false);
  for (const id of ['4711', 'wb--8832', '']) {
    const other = harness();
    const result = await other.litres.direct({ id, title: '书' }, { destDir: '/books/ybx',
      credentials: CREDS });
    assert.equal(result.reason, 'запись не из ЛитРес', id);
    assert.deepEqual(other.calls, []);
  }
});

test('the shelf comes from the record context, and an unknown shelf tries both', () => {
  const h = harness();
  assert.equal(h.litres.shelf({ subscription: true }), true);
  assert.equal(h.litres.shelf({ subscription: false }), false);
  assert.equal(h.litres.shelf({ description: 'ЛитРес · По подписке' }), true);
  assert.equal(h.litres.shelf({ source: 'ЛитРес — Купленные' }), false);
  assert.equal(h.litres.shelf({ shelf: 'litres-subscription' }), null);
  assert.equal(h.litres.shelf({ title: 'Темная башня' }), null);
  assert.equal(h.litres.shelf(null), null);
});

test('the registered job answers with a small shape and no credential', async () => {
  const h = harness();
  const run = h.actions['litres-download'];
  assert.equal(typeof run, 'function');
  const direct = await run({ id: 'litres--4711', title: 'Темная башня', subscription: true });
  assert.deepEqual({ ...direct }, { ok: true, via: 'litres', format: 'epub', reason: '' });
  assert.ok(JSON.stringify(direct).length < 192);
  const fallback = harness({ responses: { files: { status: 401, body: '{}' },
    grouped: { status: 403, body: '{"error":"PermissionMissing"}' } } });
  const viaServer = await fallback.actions['litres-download']({ id: 'litres--4711' });
  assert.deepEqual({ ...viaServer }, { ok: true, via: 'ybx', format: 'epub', reason: '' });
  for (const call of [...h.calls, ...fallback.calls]) {
    assert.ok(!`${call.url}${call.path || ''}${call.body || ''}`.includes(SID));
  }
  const bothDown = harness({ responses: { files: { status: 401, body: '{}' },
    grouped: { status: 403, body: '{}' }, server: { status: 401, error: 'http status' } } });
  const failed = await bothDown.actions['litres-download']({ id: 'litres--4711' });
  assert.equal(failed.ok, false);
  assert.match(failed.reason, /HTTP 401/);
  assert.ok(JSON.stringify(failed).length < 192);
});

test('the module ships without console logging and leaves device.json alone', () => {
  const litres = slice('  // ── Прямая загрузка ЛитРес', '  // ── Экран сна: слот');
  assert.doesNotMatch(litres, /console\./);
  assert.match(litres, /deviceApi\.fetchToSd\(url, path, \{ Cookie: 'SID=' \+ session\.sid \}\)/);
  assert.match(litres, /deviceApi\.relay\('GET', url, headers, ''\)/);
  // Сессия живёт в памяти одного вызова: ни config.json, ни файл на SD её не видят.
  assert.doesNotMatch(litres, /writeJson|writeFile|config\.json|TOKEN_PATH|pluginFile/);
  assert.equal(JSON.parse(readFileSync('ybx.crosspoint-plugin/device.json', 'utf8'))
    .download.url, 'https://my.ybx.app/api/v1/crosspoint/books/{id}/download?v=1.7.2');
});
