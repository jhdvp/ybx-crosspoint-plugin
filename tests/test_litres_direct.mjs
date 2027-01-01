import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync('src/ybx.crosspoint-plugin/plugin.js', 'utf8');

function slice(begin, end) {
  const a = source.indexOf(begin);
  const b = source.indexOf(end, a);
  assert.ok(a > 0 && b > a, `plugin.js must ship ${begin.trim()}`);
  return source.slice(a, b);
}

// The mirror wrapper, the host pairs and the download-failure rule are part of
// the harness on purpose: LitRes traffic has to prove it never passes through
// the YBX rewrite, and the fallback has to prove it uses the real gate. API and
// the base64 encoder run for real (not stubbed): the session URL and the
// sidecar body are exactly what the module builds, so a test-local value must
// not shadow them.
const code = slice('  const API = ', '  // Transport preferences')
  + slice('  const b64 =', '  const readJson =')
  + slice('  const mirrorRequest =', '  const deviceApi = api;')
  + slice('  const deviceApi = api;', '  const UPDATE_URL')
  + slice('  const downloadFailed = (result) =>', '  // Same-origin листинг')
  + slice('  const DEVICE_HOST_PAIRS = [', '  function rewriteDeviceHosts')
  + slice('  const relay = async (path, auth)', '  const number =')
  + slice('  const litresDownloadButton =', '  // ── Прямая загрузка ЛитРес')
  + slice('  // ── Прямая загрузка ЛитРес', '  // ── Экран сна: слот')
  + `
globalThis.exposed = {
  actions, session: litresSession, files: litresFileList, pick: litresPickFile,
  url: litresDownloadUrl, path: litresSdPath, direct: litresDirectDownload,
  server: ybxServerDownload, art: litresArtId, shelf: litresShelfHint,
  isLitresUrl, sidecar: writeLitresSidecar, download: downloadLitresBook,
  loadShelf: loadLitresShelf, renderLibrary: renderLitresLibrary, replaceProfile: replaceProfileContents,
  choose: mirrorRequest.choice,
};`;

const SID = 'sid-SECRET-4711';
const ACCESS = 'cp_test';
const DEVICE = {
  download: {
    url: 'https://my.ybx.app/api/v1/crosspoint/books/{id}/download?v=1.7.3',
    method: 'GET',
    headers: { Authorization: 'Bearer {token}' },
    dest_dir: '/books/ybx',
  },
};
const CREDS = { access_token: ACCESS };
const BOOK = { id: 'litres--4711', title: 'Темная башня. Стрелец' };
const SESSION_PATH = '/api/v1/crosspoint/litres/session';
const SESSION_URL = 'https://my.ybx.app' + SESSION_PATH;
const A_SESSION = { sid: SID, apiBase: 'https://api.litres.ru/foundation/api',
  appId: '115', clientHost: 'www.litres.ru' };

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

function element() {
  return {
    children: [], style: {}, hidden: false, disabled: false,
    appendChild(child) { child.parentNode = this; this.children.push(child); },
    setAttribute(k, v) { this[k] = v; },
    append(...children) { this.children.push(...children); },
    replaceChildren() { this.children.length = 0; },
    contains(node) { return this === node || this.children.some(child => child.contains(node)); },
  };
}

function harness({ responses = {}, choose = 'auto', fetchToSd = true, sleepDeviceThrows = false,
  pluginToken = CREDS, version = async () => '1.7.3' } = {}) {
  const calls = [];
  const actions = {};
  const profile = element();
  const messages = [];
  let tokenReads = 0;
  const answer = (url) => {
    if (url.includes('/litres/catalog?') || url.includes('/litres/subscription?')) {
      // Match the exact catalogue contract: HTTP query bounds + explicit stride.
      // An impossible request must not be mocked as a successful provider page.
      const params = new URL(url).searchParams;
      const limit = Number(params.get('limit'));
      const size = Number(params.get('page_size'));
      const page = Number(params.get('page'));
      if (!Number.isInteger(limit) || limit < 2 || limit > 17 ||
          !Number.isInteger(size) || size < 1 || size > 16 ||
          !Number.isInteger(page) || page < 1 || page > 1000) {
        return { status: 422, body: '{}' };
      }
      if (limit !== size && limit !== size + 1) return { status: 400, body: '{}' };
      const key = url.includes('/litres/catalog?') ? 'catalog' : 'subscription';
      const response = responses[key] ?? { status: 200, body: '{"items":[]}' };
      return typeof response === 'function' ? response({ page, limit, size }) : response;
    }
    if (url.includes(SESSION_PATH)) return responses.session ?? { status: 200, body: sessionBody() };
    if (url.includes('/files/grouped')) return responses.grouped ?? { status: 200, body: groupedFiles };
    if (url.includes('/arts/')) return responses.files ?? { status: 200, body: purchasedFiles };
    if (url.includes('/download_book_subscr')) return responses.subscr ?? { status: 200, bytes: 20480, complete: true };
    if (url.includes('catalit_download_book')) return responses.catalit ?? { status: 200, bytes: 10240, complete: true };
    if (url.includes('/api/v1/crosspoint/books/')) return responses.server ?? { status: 200, bytes: 4096, complete: true };
    return { status: 404, body: '' };
  };
  const send = (kind, rest) => {
    calls.push({ kind, ...rest });
    const result = kind === 'write'
      ? (Object.hasOwn(responses, 'sidecar') ? responses.sidecar
        : { ok: true, bytes: Buffer.from(rest.content, 'base64').length })
      : answer(rest.url);
    if (result instanceof Error) throw result;
    return result;
  };
  const deviceApi = {
    relay: async (method, url, headers, body) =>
      send('relay', { method, url, headers: { ...headers }, body }),
    registerAction: (name, handler) => { actions[name] = handler; },
    writeFile: async (path, content) => send('write', { url: path, path, content, headers: {} }),
  };
  if (fetchToSd) {
    deviceApi.fetchToSd = async (url, path, headers) =>
      send('fetch', { url, path, headers: { ...headers } });
  }
  const context = vm.createContext({
    api: deviceApi, actions, URL, Map, Set, Date, JSON, Error, Object, Array, String, Number, RegExp,
    Boolean, Math, Promise, profile, section: element,
    document: { createElement: element },
    message: (...args) => messages.push(args),
    version,
    btoa: globalThis.btoa, TextEncoder: globalThis.TextEncoder,
    token: pluginToken ? { access_token: pluginToken.access_token } : null,
    readSleepDevice: async () => {
      if (sleepDeviceThrows) throw new Error('не удалось прочитать device.json ридера');
      return responses.device ?? DEVICE;
    },
    readPluginToken: async () => {
      tokenReads += 1;
      return pluginToken;
    },
  });
  vm.runInContext(code, context);
  context.exposed.choose(choose);
  const hostOf = (call) => {
    try { return new URL(call.url).hostname; } catch { return call.url; }
  };
  // Evaluated on read: the calls arrive while the test runs, not while it is set up.
  const net = () => calls.filter((call) => call.kind !== 'write');
  return { calls, actions, hostOf, profile, messages,
    get tokenReads() { return tokenReads; },
    get net() { return net(); },
    get writes() { return calls.filter((call) => call.kind === 'write'); },
    byHost: (host) => net().filter((call) => hostOf(call) === host),
    setToken: (value) => { context.token = value; }, litres: context.exposed };
}

function shelfOf(holder, index) {
  const [heading, feedback, cards, controls] = holder.children[index].children;
  const [previous, next, retry] = controls.children;
  return { heading, feedback, cards, previous, next, retry };
}

const sidecarBody = (write) => JSON.parse(Buffer.from(write.content, 'base64').toString('utf8'));

test('the session is asked of the paired YBX origin with the plugin bearer token', async () => {
  const h = harness();
  const session = await h.litres.session(ACCESS);
  assert.equal(session.sid, SID);
  assert.equal(session.apiBase, 'https://api.litres.ru/foundation/api');
  assert.equal(session.appId, '115');
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].url, SESSION_URL);
  assert.equal(h.calls[0].method, 'GET');
  assert.equal(h.calls[0].headers.Authorization, 'Bearer ' + ACCESS);
  assert.equal(h.calls[0].headers.Cookie, undefined);
  assert.equal(h.calls[0].headers['Session-Id'], undefined);
});

test('without a plugin token there is no session request at all', async () => {
  for (const bearer of ['', null, undefined]) {
    const h = harness();
    const session = await h.litres.session(bearer);
    assert.equal(session.sid, undefined);
    assert.equal(session.error, 'нет ключа плагина');
    assert.equal(h.calls.length, 0, JSON.stringify(bearer));
  }
});

test('the direct and the fallback path both ride the same plugin token', async () => {
  const h = harness();
  const result = await h.litres.download(BOOK, { device: DEVICE, credentials: CREDS });
  assert.equal(result.ok, true);
  assert.equal(result.via, 'litres');
  const session = h.byHost('my.ybx.app')[0];
  assert.equal(session.url, SESSION_URL);
  assert.equal(session.headers.Authorization, 'Bearer ' + ACCESS);
});

test('every session refusal is named, not collapsed into one string', async () => {
  const cases = [
    ['http 401', { status: 401, body: '{}' }, /401/],
    ['http 403', { status: 403, body: '{"detail":"только по HTTPS"}' }, /403/],
    ['http 404', { status: 404, body: '{"detail":"Источник не подключён"}' }, /404/],
    ['transport', { status: 0, body: '' }, /HTTP/],
    ['relay throws', new Error('relay failed'), /HTTP/],
    ['bad json', { status: 200, body: 'not json' }, /не разобрана/],
    ['empty sid', { status: 200, body: '{"provider":"litres","sid":""}' }, /ключ сессии/],
    ['wrong provider', { status: 200, body: '{"provider":"wb","sid":"' + SID + '"}' }, /не подключён/],
  ];
  const reasons = new Set();
  for (const [label, session, pattern] of cases) {
    const h = harness({ responses: { session } });
    const declined = await h.litres.session(ACCESS);
    assert.ok(declined && !declined.sid && declined.error, label);
    assert.match(declined.error, pattern, label);
    reasons.add(declined.error);
    const result = await h.litres.download(BOOK, { device: DEVICE, credentials: CREDS });
    assert.equal(result.ok, true, label);
    assert.equal(result.via, 'ybx', label);
    assert.ok(result.fallback && result.fallback !== 'сессия недоступна', label);
    assert.equal(h.byHost('api.litres.ru').length, 0, label);
  }
  assert.ok(reasons.size >= 4, 'refusals must carry distinct reasons, got ' + reasons.size);
});

test('a sid that could break the header never reaches a LitRes request', async () => {
  const hostile = ['ab', 'has space here', 'crlf\r\nvalue', 'newline\nvalue',
    'semicolon;value', 'tab\there', 'trailing-newline\n', 'control\u0000value', 'a'.repeat(257)];
  for (const sid of hostile) {
    const h = harness({ responses: { session: { status: 200, body: sessionBody({ sid }) } } });
    const declined = await h.litres.session(ACCESS);
    assert.equal(declined.sid, undefined, JSON.stringify(sid));
    assert.equal(declined.error, 'ключ сессии не подошёл', JSON.stringify(sid));
    assert.equal(h.calls.length, 1, JSON.stringify(sid));
    const result = await h.litres.download({ ...BOOK }, { device: DEVICE, credentials: CREDS });
    assert.equal(result.via, 'ybx', JSON.stringify(sid));
    assert.equal(h.byHost('api.litres.ru').length, 0, JSON.stringify(sid));
  }
  // A safe sid of the allowed charset and length passes.
  const good = 'AbCd_Ef.12:345-678+/=';
  const h = harness({ responses: { session: { status: 200, body: sessionBody({ sid: good }) } } });
  assert.equal((await h.litres.session(ACCESS)).sid, good);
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
    ['credentials in download', { download_base: 'https://u:p@www.litres.ru/download_book' }],
    ['foreign client host', { client_host: 'attacker.example' }],
    ['non numeric app id', { app_id: 'javascript:1' }],
  ];
  for (const [label, overrides] of refusals) {
    const h = harness({ responses: { session: { status: 200, body: sessionBody(overrides) } } });
    const declined = await h.litres.session(ACCESS);
    assert.ok(declined && !declined.sid && declined.error, label);
    assert.equal(h.calls.length, 1, label);
  }
});

test('both www and catalit download hosts are accepted, and the SID still reaches no URL', async () => {
  for (const download_base of ['https://www.litres.ru/download_book',
    'https://catalit.litres.ru/pages/catalit_download_book/']) {
    const h = harness({ responses: { session: { status: 200, body: sessionBody({ download_base }) } } });
    const session = await h.litres.session(ACCESS);
    assert.equal(session.sid, SID, download_base);
    const result = await h.litres.download(BOOK, { device: DEVICE, credentials: CREDS });
    assert.equal(result.ok, true, download_base);
    assert.equal(result.via, 'litres', download_base);
    for (const call of h.calls) {
      assert.ok(!String(call.url).includes(SID), call.url);
      if (call.path) assert.ok(!call.path.includes(SID), call.path);
    }
  }
});

test('a purchased book downloads through Catalit and writes the metadata sidecar', async () => {
  const h = harness();
  const result = await h.litres.download(BOOK, { device: DEVICE, credentials: CREDS });
  assert.equal(result.ok, true);
  assert.equal(result.via, 'litres');
  assert.equal(result.subscription, false);
  assert.equal(result.format, 'epub');
  assert.deepEqual(h.net.map((call) => call.url), [
    SESSION_URL,
    'https://api.litres.ru/foundation/api/arts/4711/files',
    'https://catalit.litres.ru/pages/catalit_download_book/?art=4711&type=epub',
  ]);
  const fetched = h.byHost('catalit.litres.ru')[0];
  assert.equal(fetched.path, '/books/ybx/litres--4711 - Темная башня. Стрелец.epub');
  assert.deepEqual(fetched.headers, { Cookie: `SID=${SID}` });
  // The sidecar mirrors device.json download.sidecar: {dest}.meta.json + book_id.
  assert.equal(h.writes.length, 1);
  assert.equal(h.writes[0].path, fetched.path + '.meta.json');
  assert.deepEqual(sidecarBody(h.writes[0]), { book_id: 'litres--4711', provider: 'litres' });
  assert.equal(JSON.stringify(result).includes(SID), false);
});

test('a subscription book keeps the name up to the first dot and writes its sidecar', async () => {
  const h = harness();
  const result = await h.litres.download({ ...BOOK, subscription: true },
    { device: DEVICE, credentials: CREDS });
  assert.equal(result.ok, true);
  assert.equal(result.subscription, true);
  assert.deepEqual(h.net.map((call) => call.url), [
    SESSION_URL,
    'https://api.litres.ru/foundation/api/arts/4711/files/grouped',
    'https://www.litres.ru/download_book_subscr/4711/779/'
      + encodeURIComponent('Темная башня') + '.epub',
  ]);
  assert.deepEqual(h.byHost('www.litres.ru')[0].headers, { Cookie: `SID=${SID}` });
  assert.equal(h.writes.length, 1);
  assert.deepEqual(sidecarBody(h.writes[0]), { book_id: 'litres--4711', provider: 'litres' });
});

test('a failed or unconfirmed binding is visible by the clicked download button; saved file is untouched', async () => {
  for (const sidecar of [new Error('SD write failed'), { ok: false }, { ok: true, bytes: 0 },
    { ok: true, bytes: 3 }, { ok: true }, null]) {
    const h = harness({ responses: {
      sidecar,
      subscription: { status: 200, body: JSON.stringify({ items: [BOOK] }) },
    } });
    await h.litres.renderLibrary();
    const [, load, holder] = h.profile.children[0].children;
    await load.onclick();
    const actions = shelfOf(holder, 1).cards.children[0].children[2];
    const button = actions.children[0];
    await button.onclick();
    assert.equal(h.messages.at(-1)[1], 'warn', 'partial success has its own state');
    assert.match(h.messages.at(-1)[0], /скачан/i);
    assert.match(h.messages.at(-1)[0], /привязка.*не подтверждена/i);
    assert.equal(actions.children.length, 2, 'warning is visible beside the button without scrolling');
    assert.match(actions.children[1].textContent, /привязка.*не подтверждена/i);
    assert.equal(button.disabled, false);
    assert.equal(h.writes.length, 1);
    assert.equal(h.net.filter(c => c.kind === 'fetch').length, 1, 'no second download or fallback');
  }
});

test('only an explicit repeated click runs another transfer; same-file confirmed binding clears the note', async () => {
  const responses = { sidecar: new Error('write failed'),
    catalog: { status: 200, body: JSON.stringify({ items: [BOOK] }) } };
  const h = harness({ responses });
  await h.litres.renderLibrary();
  const [, load, holder] = h.profile.children[0].children;
  await load.onclick();
  const actions = shelfOf(holder, 0).cards.children[0].children[2];
  const button = actions.children[0];
  await button.onclick();
  await button.onclick();
  assert.equal(actions.children.length, 2, 'only one inline warning');
  assert.equal(actions.children[1].hidden, false);
  delete responses.sidecar;
  await button.onclick();
  assert.equal(actions.children[1].hidden, true);
  assert.equal(h.messages.at(-1)[1], 'ok');
  assert.equal(h.net.filter(c => c.kind === 'fetch').length, 3);
});

test('sidecar failure is a partial success, not a failed download, for EPUB and FB3 job callers', async () => {
  for (const extension of ['epub', 'fb3']) {
    const h = harness({ responses: { sidecar: new Error('do not expose raw failure'),
      files: { status: 200, body: JSON.stringify({ payload: { data: [
        { id: 47, extension, filename: 'synthetic.' + extension },
      ] } }) },
    } });
    const info = await h.actions['litres-download']({ id: BOOK.id, subscription: false });
    assert.deepEqual({...info}, { ok: true, via: 'litres', format: extension, reason: '',
      warning: 'sidecar_unconfirmed' });
    assert.ok(Buffer.byteLength(JSON.stringify(info)) < 192);
    assert.equal(h.net.filter(c => c.kind === 'fetch').length, 1);
    assert.equal(h.writes.length, 1);
  }
});

test('grouped and flat answers are flattened, and only the main file is chosen', async () => {
  const h = harness();
  assert.deepEqual({ ...h.litres.pick(await h.litres.files('4711', A_SESSION, false)) },
    { format: 'epub', stem: 'Темная башня', id: 902 });
  assert.deepEqual({ ...h.litres.pick(await h.litres.files('4711', A_SESSION, true)) },
    { format: 'epub', stem: 'Темная башня', id: 779 });
  const flat = h.net[0];
  assert.equal(flat.headers['Session-Id'], SID);
  assert.equal(flat.headers.Cookie, undefined);
  assert.equal(flat.headers['App-Id'], '115');
  assert.equal(flat.headers['Client-Host'], 'www.litres.ru');
  assert.equal(flat.headers['Ui-Language-Code'], 'ru');
  assert.equal(flat.headers.Accept, 'application/json');
  const grouped = h.net[1];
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

test('a listing without a numeric 2xx status is not treated as a success', async () => {
  // status === undefined used to slip past `res.status < 200 || >= 300`.
  const h = harness({ responses: { files: { body: purchasedFiles } } });
  assert.equal(await h.litres.files('4711', A_SESSION, false), null);
  const status302 = harness({ responses: { files: { status: 302, body: purchasedFiles } } });
  assert.equal(await status302.litres.files('4711', A_SESSION, false), null);
  const ok = harness({ responses: { files: { status: 200, body: purchasedFiles } } });
  assert.ok(Array.isArray(await ok.litres.files('4711', A_SESSION, false)));
});

test('a status-less listing falls back to the server without a LitRes download', async () => {
  const h = harness({ responses: { files: { body: purchasedFiles }, grouped: { body: '{}' } } });
  const result = await h.litres.download(BOOK, { device: DEVICE, credentials: CREDS });
  assert.equal(result.via, 'ybx');
  assert.equal(result.fallback, 'нет подходящего файла');
  assert.equal(h.byHost('catalit.litres.ru').length, 0);
  assert.equal(h.byHost('www.litres.ru').length, 0);
});

test('the SID travels in headers only — never in a URL, a path, a file or a result', async () => {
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
      if (call.content) assert.ok(!call.content.includes(SID), 'sidecar body carries a secret');
    }
    assert.equal(JSON.stringify(result).includes(SID), false);
    const credential = h.net.flatMap((call) => Object.entries(call.headers)
      .filter(([name]) => /^(cookie|session-id)$/i.test(name)).map(([, value]) => value));
    assert.deepEqual(credential, credentialHeaders, kind);
    const listing = kind === 'files' ? '/arts/4711/files' : '/arts/4711/files/grouped';
    assert.equal(h.net.filter((call) => call.url.endsWith(listing)).length, 1);
  }
});

test('LitRes hosts are never rewritten onto the YBX mirrors', async () => {
  for (const [choice, ybxHost] of [['auto', 'my.ybx.app'], ['eu', 'emy.ybx.app'], ['pt', 'pmy.ybx.app']]) {
    const h = harness({ choose: choice });
    const result = await h.litres.download({ ...BOOK, subscription: true },
      { device: DEVICE, credentials: CREDS });
    assert.equal(result.ok, true, choice);
    assert.deepEqual([...new Set(h.net.map((call) => h.hostOf(call)))],
      [ybxHost, 'api.litres.ru', 'www.litres.ru'], choice);
    for (const call of h.net.filter((call) => /\.litres\.ru$/.test(h.hostOf(call)))) {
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
    assert.equal(server.url, 'https://my.ybx.app/api/v1/crosspoint/books/litres--4711/download?v=1.7.3');
    assert.deepEqual(server.headers, { Authorization: 'Bearer ' + ACCESS });
    assert.equal(server.path, '/books/ybx/litres--4711 - Темная башня. Стрелец.epub');
    assert.equal(h.writes.length, 0, 'a server fallback must not write the direct sidecar');
    const wire = h.calls.map((call) => `${call.url}${call.path || ''}${call.body || ''}`).join('|');
    assert.ok(!wire.includes(SID), JSON.stringify(responses));
  }
});

test('the server fallback rejects a zero-byte or truncated write as failure', async () => {
  for (const server of [{ status: 200, bytes: 0, complete: true }, { status: 200, bytes: 512, complete: false }]) {
    const h = harness({ responses: { server } });
    const result = await h.litres.server(BOOK, { token: ACCESS, device: DEVICE });
    assert.equal(result.ok, false, JSON.stringify(server));
    assert.equal(result.reason, 'сервер вернул пустой файл', JSON.stringify(server));
  }
  const ok = harness();
  const good = await ok.litres.server(BOOK, { token: ACCESS, device: DEVICE });
  assert.equal(good.ok, true);
  assert.equal(good.bytes, 4096);
});

test('the direct path accepts a complete 2xx write without a byte count', async () => {
  for (const size of [{}, { bytes: undefined }, { bytes: null }]) {
    const h = harness({ responses: { catalit: { status: 200, complete: true, ...size } } });
    const result = await h.litres.download(BOOK, { device: DEVICE, credentials: CREDS });
    assert.equal(result.ok, true);
    assert.equal(result.via, 'litres');
    assert.equal(result.bytes, undefined);
    assert.equal(h.writes.length, 1);
  }
});

test('the server fallback accepts a complete 2xx write without a byte count', async () => {
  for (const size of [{}, { bytes: undefined }, { bytes: null }]) {
    const h = harness({ responses: { server: { status: 200, complete: true, ...size } } });
    const result = await h.litres.server(BOOK, { token: ACCESS, device: DEVICE });
    assert.equal(result.ok, true);
    assert.equal(result.bytes, size.bytes);
  }
  const zeroStr = harness({ responses: { server: { status: 200, bytes: '0', complete: true } } });
  assert.equal((await zeroStr.litres.server(BOOK, { token: ACCESS, device: DEVICE })).ok, false);
});

test('the LitRes panel distinguishes empty, unavailable and a successful sibling shelf', async () => {
  const empty = harness();
  await empty.litres.renderLibrary();
  const [, load, holder] = empty.profile.children[0].children;
  assert.equal(empty.calls.length, 0);
  await load.onclick();
  for (const index of [0, 1]) {
    const shelf = shelfOf(holder, index);
    assert.match(shelf.feedback.textContent, /нет доступных книг/i);
    assert.equal(shelf.cards.children.length, 0);
    assert.equal(shelf.next.disabled, true);
    assert.equal(shelf.retry.hidden, true);
  }
  assert.equal(holder.hidden, false);
  assert.equal(load.hidden, true);

  for (const [catalog, reason] of [
    [{ status: 502, body: '{}' }, 'HTTP 502'],
    [{ status: 503, body: '{}' }, 'HTTP 503'],
    [new Error('relay failed'), 'нет связи с YBX'],
    [{ status: 200, body: '{}' }, 'неверный ответ сервера'],
  ]) {
    const responses = { catalog, subscription: { status: 200, body: JSON.stringify({ items: [BOOK] }) } };
    const h = harness({ responses });
    await h.litres.renderLibrary();
    const [, button, results] = h.profile.children[0].children;
    await button.onclick();
    const bad = shelfOf(results, 0);
    const good = shelfOf(results, 1);
    assert.match(bad.feedback.textContent, new RegExp(reason));
    assert.equal(bad.cards.children.length, 0);
    assert.equal(bad.retry.hidden, false);
    assert.equal(good.cards.children.length, 1, 'a successful sibling is still visible');
    assert.equal(results.hidden, false);
    responses.catalog = { status: 200, body: JSON.stringify({ items: [BOOK] }) };
    await bad.retry.onclick();
    assert.equal(bad.cards.children.length, 1);
    assert.equal(bad.retry.hidden, true);
    assert.equal(h.net.filter(c => c.url.includes('/litres/subscription?')).length, 1);
  }
});

test('direct catalogue uses valid explicit stride and shows >32 books without a duplicated lookahead', async () => {
  const fixture = (start, count, hideFirst = false) => {
    const rows = [
      ...(hideFirst ? [{ id: 'hidden-nonbook' }] : []),
      ...Array.from({ length: count }, (_, index) => ({
        id: 'litres--' + (start + index), title: 'Книга ' + (start + index),
      })),
    ];
    return ({ page, limit, size }) => {
      assert.equal(limit, 11);
      assert.equal(size, 10);
      return { status: 200, body: JSON.stringify({
        items: rows.slice((page - 1) * size, (page - 1) * size + limit),
      }) };
    };
  };
  const h = harness({ responses: { catalog: fixture(100, 36, true), subscription: fixture(200, 15) } });
  const first = await h.litres.loadShelf('/api/v1/crosspoint/litres/subscription',
    true, 'ЛитРес — Подписка', ACCESS, 1, '1.7.5');
  assert.equal(first.books.length, 10);
  assert.equal(first.hasNext, true);
  assert.equal(first.books[0].id, 'litres--200');
  assert.equal(first.books[0].subscription, true);

  await h.litres.renderLibrary();
  const [, load, holder] = h.profile.children[0].children;
  await load.onclick();
  const bought = shelfOf(holder, 0);
  const subs = shelfOf(holder, 1);
  assert.equal(bought.cards.children.length, 9);
  assert.equal(subs.cards.children.length, 10);
  assert.equal(bought.previous.disabled, true);
  assert.equal(bought.next.disabled, false);
  const titles = () => bought.cards.children.map(card => card.children[0].textContent);
  const seen = titles();
  for (let page = 2; page <= 4; page++) {
    await bought.next.onclick();
    seen.push(...titles());
    assert.match(bought.feedback.textContent, new RegExp('Страница ' + page));
    assert.ok(bought.cards.children.length <= 10);
  }
  assert.deepEqual(seen, Array.from({ length: 36 }, (_, i) => 'Книга ' + (100 + i)));
  assert.equal(new Set(seen).size, 36);
  assert.equal(bought.next.disabled, true);
  assert.equal(subs.cards.children[0].children[0].textContent, 'Книга 200');
  await bought.previous.onclick();
  assert.equal(titles()[0], 'Книга 119');
  assert.equal(bought.next.disabled, false);
  assert.deepEqual(h.net.filter(c => c.url.includes('/litres/catalog?'))
    .map(c => Number(new URL(c.url).searchParams.get('page'))), [1, 2, 3, 4, 3]);

  const button = subs.cards.children[0].children[2].children[0];
  const caption = button.textContent;
  const download = button.onclick();
  assert.equal(button.disabled, true);
  await download;
  assert.equal(button.disabled, false);
  assert.equal(button.textContent, caption);
  assert.equal(h.messages.at(-1)[1], 'ok');
  assert.ok(h.calls.some(({ url }) => url.endsWith('/arts/200/files/grouped')));
  assert.equal(h.tokenReads, 0);
});

test('a failed next page keeps the previous complete page and retries its own target', async () => {
  let fail = true;
  const h = harness({ responses: { catalog: ({ page }) => {
    if (page === 2 && fail) return { status: 503, body: '{}' };
    return { status: 200, body: JSON.stringify({ items: Array.from(
      { length: page === 1 ? 11 : 1 }, (_, i) => ({ id: 'litres--' + (page * 100 + i) })),
    }) };
  } } });
  await h.litres.renderLibrary();
  const [, load, holder] = h.profile.children[0].children;
  await load.onclick();
  const shelf = shelfOf(holder, 0);
  const original = shelf.cards.children.slice();
  await shelf.next.onclick();
  assert.deepEqual(shelf.cards.children, original);
  assert.match(shelf.feedback.textContent, /HTTP 503/);
  assert.match(shelf.feedback.textContent, /Показана страница 1/);
  assert.equal(shelf.retry.hidden, false);
  fail = false;
  await shelf.retry.onclick();
  assert.equal(shelf.cards.children.length, 1);
  assert.match(shelf.feedback.textContent, /Страница 2/);
  assert.equal(shelf.retry.hidden, true);
  assert.deepEqual(h.net.filter(c => c.url.includes('/litres/catalog?'))
    .map(c => Number(new URL(c.url).searchParams.get('page'))), [1, 2, 2]);
});

test('late shelf response after account change cannot be rendered or retried with a new token', async () => {
  let release;
  const h = harness({ responses: { catalog: () => new Promise(resolve => { release = resolve; }) } });
  await h.litres.renderLibrary();
  const [, load, holder] = h.profile.children[0].children;
  const loading = load.onclick();
  const shelf = shelfOf(holder, 0);
  assert.match(shelf.feedback.textContent, /Загружаем/);
  assert.equal(shelf.next.disabled, true);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(typeof release, 'function');
  h.setToken({ access_token: 'cp_other_fixture' });
  release({ status: 200, body: JSON.stringify({ items: [BOOK] }) });
  await loading;
  assert.equal(shelf.cards.children.length, 0);
  const before = h.net.length;
  await shelf.retry.onclick();
  assert.equal(h.net.length, before);
});

test('already rendered cards cannot download under a changed account', async () => {
  const h = harness({ responses: { catalog: { status: 200, body: JSON.stringify({ items: [BOOK] }) } } });
  await h.litres.renderLibrary();
  const [, load, holder] = h.profile.children[0].children;
  await load.onclick();
  const button = shelfOf(holder, 0).cards.children[0].children[2].children[0];
  h.setToken({ access_token: 'cp_other_fixture' });
  const before = h.net.length;
  await button.onclick();
  assert.equal(h.net.length, before);
});


const fullLitresPage = (start) => ({ status: 200, body: JSON.stringify({ items:
  Array.from({ length: 11 }, (_, i) => ({ id: 'litres--' + (start + i), title: 'Книга ' + (start + i) })),
}) });

for (const [which, status, detail] of [
  ['catalog', 401, 'Expired pairing'],
  ['catalog', 404, 'Unknown source'], ['subscription', 404, 'Unknown source'],
  ['catalog', 409, 'Подключите ЛитРес заново в кабинете YBX'],
]) {
  test('confirmed access change clears both shelf pages until explicit reload: ' + which + ' ' + status, async () => {
    const responses = { catalog: fullLitresPage(100), subscription: fullLitresPage(200) };
    const h = harness({ responses });
    await h.litres.renderLibrary();
    const [note, load, holder] = h.profile.children[0].children;
    await load.onclick();
    const affected = shelfOf(holder, which === 'catalog' ? 0 : 1);
    const sibling = shelfOf(holder, which === 'catalog' ? 1 : 0);
    const oldDownload = sibling.cards.children[0].children[2].children[0];
    const other = which === 'catalog' ? 'subscription' : 'catalog';
    let finish;
    responses[other] = () => new Promise(resolve => { finish = resolve; });
    const inFlight = sibling.next.onclick();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(typeof finish, 'function');
    responses[which] = { status, body: JSON.stringify({ detail }) };
    await affected.next.onclick();
    finish(fullLitresPage(300));
    await inFlight;
    assert.equal(holder.hidden, true);
    assert.equal(holder.children.length, 0);
    assert.equal(load.disabled, false);
    assert.equal(load.hidden, false);
    assert.match(note.textContent, new RegExp('HTTP ' + status));
    const requests = h.net.length;
    await oldDownload.onclick();
    await affected.retry.onclick();
    await sibling.next.onclick();
    assert.equal(h.net.length, requests, 'retired controls never issue a request');
    responses.catalog = fullLitresPage(500);
    responses.subscription = fullLitresPage(600);
    await load.onclick();
    assert.equal(holder.children.length, 2);
    assert.equal(shelfOf(holder, 0).cards.children[0].children[0].textContent, 'Книга 500');
    assert.equal(shelfOf(holder, 1).cards.children[0].children[0].textContent, 'Книга 600');
    assert.deepEqual(h.net.slice(-2).map(c => new URL(c.url).searchParams.get('page')), ['1', '1']);
    await oldDownload.onclick();
    assert.equal(h.net.length, requests + 2, 'old generation stays retired after recovery');
  });
}

for (const [status, detail] of [[404, 'No active LitRes subscription'], [404, 'Not Found'], [403, 'Forbidden']]) {
  test('shelf-local refusal clears only that list and restarts it from page one: ' + detail, async () => {
    const responses = { catalog: fullLitresPage(100), subscription: fullLitresPage(200) };
    const h = harness({ responses });
    await h.litres.renderLibrary();
    const [, load, holder] = h.profile.children[0].children;
    await load.onclick();
    const bought = shelfOf(holder, 0), subs = shelfOf(holder, 1);
    const oldDownload = subs.cards.children[0].children[2].children[0];
    const boughtCards = bought.cards.children.slice();
    responses.subscription = { status, body: JSON.stringify({ detail }) };
    await subs.next.onclick();
    assert.equal(subs.cards.children.length, 0);
    assert.equal(subs.next.disabled, true);
    assert.equal(subs.previous.disabled, true);
    assert.equal(subs.retry.hidden, false);
    assert.deepEqual(bought.cards.children, boughtCards);
    const requests = h.net.length;
    await oldDownload.onclick();
    assert.equal(h.net.length, requests);
    responses.subscription = fullLitresPage(700);
    await subs.retry.onclick();
    assert.equal(h.net.length, requests + 1);
    assert.match(h.net.at(-1).url, /subscription\?page=1&/);
    assert.equal(subs.cards.children[0].children[0].textContent, 'Книга 700');
  });
}


test('delayed version read must not append a LitRes panel after profile navigation', async () => {
  let finish;
  const h = harness({ version: () => new Promise(resolve => { finish = resolve; }) });
  const mounting = h.litres.renderLibrary();
  assert.equal(typeof finish, 'function');
  h.litres.replaceProfile();
  const book = element();
  h.profile.appendChild(book);
  finish('1.7.5');
  await mounting;
  assert.deepEqual(h.profile.children, [book]);
  assert.equal(h.net.length, 0);
});

test('same-bearer detached page controls cannot navigate, retry or download in a new profile', async () => {
  const h = harness({ responses: { catalog: fullLitresPage(100) } });
  await h.litres.renderLibrary();
  const [, loadOld, holderOld] = h.profile.children[0].children;
  await loadOld.onclick();
  const old = shelfOf(holderOld, 0);
  const oldDownload = old.cards.children[0].children[2].children[0];
  h.litres.replaceProfile();
  const count = h.net.length;
  await old.next.onclick();
  await old.retry.onclick();
  await oldDownload.onclick();
  assert.equal(h.net.length, count);
  await h.litres.renderLibrary();
  const [, loadNew, holderNew] = h.profile.children[0].children;
  await loadNew.onclick();
  assert.equal(h.net.length, count + 2);
  assert.equal(shelfOf(holderNew, 0).cards.children.length, 10);
  await old.next.onclick();
  await oldDownload.onclick();
  assert.equal(h.net.length, count + 2);
});

for (const status of [401, 409]) {
  for (const changeBearer of [false, true]) {
    test('late old-view ' + status + ' fences only a current view of the same bearer: ' + changeBearer, async () => {
      const responses = { catalog: fullLitresPage(100), subscription: fullLitresPage(200) };
      const h = harness({ responses });
      await h.litres.renderLibrary();
      const [, oldLoad, oldHolder] = h.profile.children[0].children;
      await oldLoad.onclick();
      let finish;
      responses.catalog = () => new Promise(resolve => { finish = resolve; });
      const late = shelfOf(oldHolder, 0).next.onclick();
      await Promise.resolve();
      await Promise.resolve();
      assert.equal(typeof finish, 'function');
      h.litres.replaceProfile();
      if (changeBearer) h.setToken({ access_token: 'cp_other_fixture' });
      responses.catalog = fullLitresPage(300);
      await h.litres.renderLibrary();
      const [note, load, holder] = h.profile.children[0].children;
      await load.onclick();
      const button = shelfOf(holder, 0).cards.children[0].children[2].children[0];
      finish({ status, body: JSON.stringify({ detail: 'Changed access' }) });
      await late;
      if (changeBearer) {
        assert.equal(holder.hidden, false);
        assert.equal(holder.children.length, 2);
        assert.equal(shelfOf(holder, 0).cards.children[0].children[0].textContent, 'Книга 300');
      } else {
        assert.equal(holder.hidden, true);
        assert.equal(holder.children.length, 0);
        assert.match(note.textContent, new RegExp('HTTP ' + status));
        assert.equal(load.disabled, false);
        const count = h.net.length;
        await button.onclick();
        assert.equal(h.net.length, count);
        await load.onclick();
        assert.equal(holder.children.length, 2);
      }
    });
  }
}

test('late denial during replacement version read is carried into current panel', async () => {
  const responses = { catalog: fullLitresPage(100) };
  let holdVersion = false, finishVersion;
  const h = harness({ responses, version: () => holdVersion
    ? new Promise(resolve => { finishVersion = resolve; }) : Promise.resolve('1.7.5') });
  await h.litres.renderLibrary();
  const [, oldLoad, oldHolder] = h.profile.children[0].children;
  await oldLoad.onclick();
  let finish;
  responses.catalog = () => new Promise(resolve => { finish = resolve; });
  const late = shelfOf(oldHolder, 0).next.onclick();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(typeof finish, 'function');
  h.litres.replaceProfile();
  holdVersion = true;
  const pending = h.litres.renderLibrary();
  finish({ status: 409, body: '{}' });
  await late;
  finishVersion('1.7.5');
  await pending;
  const [note, load, holder] = h.profile.children[0].children;
  assert.match(note.textContent, /HTTP 409/);
  assert.equal(holder.hidden, true);
  assert.equal(load.disabled, false);
  responses.catalog = fullLitresPage(300);
  await load.onclick();
  assert.equal(holder.children.length, 2);
});

test('oversized page fails closed instead of creating arbitrarily many cards', async () => {
  const h = harness({ responses: { catalog: { status: 200, body: JSON.stringify({
    items: Array.from({ length: 12 }, (_, i) => ({ id: 'litres--' + (100 + i) })),
  }) } } });
  await h.litres.renderLibrary();
  const [, load, holder] = h.profile.children[0].children;
  await load.onclick();
  const shelf = shelfOf(holder, 0);
  assert.match(shelf.feedback.textContent, /неверный ответ сервера/);
  assert.equal(shelf.cards.children.length, 0);
  assert.equal(shelf.retry.hidden, false);
});

test('one shelf answer is enough: no second file is fetched after a refusal', async () => {
  const h = harness({ responses: { files: { status: 200, body: '{"payload":{"data":[]}}' },
    grouped: { status: 403, body: '{"error":"PermissionMissing"}' } } });
  const result = await h.litres.download(BOOK, { device: DEVICE, credentials: CREDS });
  assert.equal(result.via, 'ybx');
  assert.equal(result.fallback, 'нет подходящего файла');
  assert.deepEqual(h.net.filter((call) => call.url.includes('/arts/')).map((call) => call.url), [
    'https://api.litres.ru/foundation/api/arts/4711/files',
    'https://api.litres.ru/foundation/api/arts/4711/files/grouped',
  ]);
  assert.equal(h.net.filter((call) => call.kind === 'fetch'
    && /\.litres\.ru$/.test(h.hostOf(call))).length, 0);
});

test('a failed download is not retried on the other shelf', async () => {
  const h = harness({ responses: { catalit: { status: 403, error: 'http status' } } });
  const result = await h.litres.download(BOOK, { device: DEVICE, credentials: CREDS });
  assert.equal(result.via, 'ybx');
  assert.match(result.fallback, /HTTP 403/);
  assert.deepEqual(h.net.filter((call) => call.url.includes('/arts/')).map((call) => call.url),
    ['https://api.litres.ru/foundation/api/arts/4711/files']);
});

test('a subscription hint from the record reaches /files/grouped first', async () => {
  const h = harness();
  const result = await h.litres.download(
    { ...BOOK, provider: 'litres', list_title: 'ЛитРес — Подписка' },
    { device: DEVICE, credentials: CREDS });
  assert.equal(result.ok, true);
  assert.equal(result.subscription, true);
  assert.deepEqual(h.net.filter((call) => call.url.includes('/arts/')).map((call) => call.url),
    ['https://api.litres.ru/foundation/api/arts/4711/files/grouped']);
});

test('a throwing readSleepDevice does not stop the direct download', async () => {
  const h = harness({ sleepDeviceThrows: true });
  const result = await h.litres.download(BOOK, { credentials: CREDS });
  assert.equal(result.ok, true);
  assert.equal(result.via, 'litres');
  assert.ok(result.path.startsWith('/books/ybx/'), result.path);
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
    ['unfilled template', 'https://my.ybx.app/api/v1/crosspoint/books/{id}/{title}/download?v=1.7.3',
      'адрес YBX не заполнен'],
    ['foreign host', 'https://attacker.example/api/v1/crosspoint/books/{id}/download?v=1.7.3',
      'адрес YBX не из пары зеркал'],
    ['plain http', 'http://my.ybx.app/api/v1/crosspoint/books/{id}/download?v=1.7.3',
      'адрес YBX не из пары зеркал'],
    ['other path', 'https://my.ybx.app/api/v1/books/{id}/download?v=1.7.3',
      'адрес YBX не из пары зеркал'],
    ['userinfo', 'https://u:p@my.ybx.app/api/v1/crosspoint/books/{id}/download?v=1.7.3',
      'адрес YBX не из пары зеркал'],
  ];
  for (const [label, url, reason] of cases) {
    const h = harness();
    const result = await h.litres.server(BOOK, {
      token: ACCESS, device: { download: { ...DEVICE.download, url } },
    });
    assert.equal(result.ok, false, label);
    assert.equal(result.reason, reason, label);
    assert.equal(h.calls.length, 0, label);
  }
  const noKey = harness();
  assert.equal((await noKey.litres.server(BOOK, { device: DEVICE, token: '' })).reason,
    'нет ключа плагина');
  const noTemplate = harness();
  assert.equal((await noTemplate.litres.server(BOOK, { device: {}, token: ACCESS })).reason,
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

test('trailing dots and spaces never stack onto the extension', () => {
  const h = harness();
  assert.equal(h.litres.path('/books/ybx', { id: 'litres--4711', title: 'Война.' }, 'epub'),
    '/books/ybx/litres--4711 - Война.epub');
  assert.equal(h.litres.path('/books/ybx', { id: 'litres--4711', title: 'Война... ' }, 'epub'),
    '/books/ybx/litres--4711 - Война.epub');
  assert.equal(h.litres.path('/books/ybx', { id: 'litres--4711', title: 'Война   ' }, 'fb3'),
    '/books/ybx/litres--4711 - Война.fb3');
  // A title cut at the length limit must not leave a trailing dot either.
  const cut = h.litres.path('/books/ybx', { id: 'litres--9', title: 'A'.repeat(79) + '.' }, 'epub');
  assert.ok(cut.endsWith('A'.repeat(79) + '.epub'), cut);
  assert.doesNotMatch(cut, /\.\./, cut);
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
  assert.equal(h.litres.isLitresUrl('https://catalit.litres.ru/x'), true);
  assert.equal(h.litres.isLitresUrl('http://www.litres.ru/x'), false);
  assert.equal(h.litres.isLitresUrl('https://litres.ru/x'), false);
  for (const id of ['4711', 'wb--8832', '']) {
    const other = harness();
    const result = await other.litres.direct({ id, title: '书' }, { destDir: '/books/ybx',
      token: ACCESS });
    assert.equal(result.reason, 'запись не из ЛитРес', id);
    assert.deepEqual(other.calls, []);
  }
});

test('the shelf comes from the record context, and an unknown shelf tries both', () => {
  const h = harness();
  assert.equal(h.litres.shelf({ subscription: true }), true);
  assert.equal(h.litres.shelf({ subscription: false }), false);
  assert.equal(h.litres.shelf({ list_title: 'ЛитРес — Подписка' }), true);
  assert.equal(h.litres.shelf({ list_title: 'ЛитРес — Купленные' }), false);
  assert.equal(h.litres.shelf({ description: 'По подписке' }), true);
  assert.equal(h.litres.shelf({ source: 'Купленные' }), false);
  assert.equal(h.litres.shelf({ provider: 'litres' }), null);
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

test('the module ships no console logging, uses Bearer on the session route, and writes the sidecar', () => {
  const litres = slice('  // ── Прямая загрузка ЛитРес', '  // ── Экран сна: слот');
  assert.doesNotMatch(litres, /console\./);
  assert.match(litres, /deviceApi\.fetchToSd\(url, path, \{ Cookie: 'SID=' \+ session\.sid \}\)/);
  assert.match(litres, /deviceApi\.relay\('GET', url, headers, ''\)/);
  // Сессия берётся ключом плагина cp_ по Bearer, а не парой device id/ключ.
  assert.ok(litres.includes("'Bearer ' + tokenKey"), 'session must use Bearer auth');
  assert.ok(litres.includes('/api/v1/crosspoint/litres/session'), 'must use the crosspoint session route');
  assert.doesNotMatch(litres, /device_id|device_key|connectors\/litres\/session/);
  // Sidecar пишется в {dest}.meta.json; сама сессия живёт в памяти одного вызова:
  // ни config.json, ни token.json, ни файл плагина её не видят.
  assert.ok(litres.includes('writeLitresSidecar') && litres.includes("api.writeFile(dest + '.meta.json'"));
  assert.doesNotMatch(litres, /writeJson|config\.json|TOKEN_PATH|pluginFile/);
  assert.equal(JSON.parse(readFileSync('src/ybx.crosspoint-plugin/device.json', 'utf8'))
    .download.url, 'https://my.ybx.app/api/v1/crosspoint/books/{id}/download?v=1.7.5');
});
