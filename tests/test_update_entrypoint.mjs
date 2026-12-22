import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

// Execute the complete CrossPoint.registerPlugin callback with a synthetic reader.
// Never contact firmware or a provider, and never read a real token or SD card.
const js = readFileSync('ybx.crosspoint-plugin/plugin.js', 'utf8');
class Element {
  constructor(tag) {
    Object.assign(this, { tag, children: [], attributes: {}, dataset: {}, style: {},
      classList: { add() {}, toggle() {} }, textContent: '', hidden: false });
  }
  appendChild(e) {
    if (e.parent) e.parent.children = e.parent.children.filter(x => x !== e);
    this.children.push(e); e.parent = this; return e;
  }
  append(...elements) { for (const e of elements) this.appendChild(e); }
  replaceChildren(...elements) { this.children.forEach(e => e.parent = null); this.children = []; this.append(...elements); }
  setAttribute(k, v) { this.attributes[k] = v; }
  *all() { yield this; for (const e of this.children) yield* e.all(); }
}
const checkLabel = 'Проверить обновление', installLabel = 'Обновить';
const endpoint = 'https://ybx.app/crosspoint-plugin/latest.json';
const settle = () => new Promise(resolve => setImmediate(resolve));
const result = (status, value = {}) => ({ status, ok: status >= 200 && status < 300, json: async () => value });
function panel({ profile = 'signed-out', installed = '1.7.3', releases = ['1.7.3'], pending, caps = {} } = {}) {
  const root = new Element('root'), calls = [];
  const button = label => [...root.all()].find(e => e.tag === 'button' && e.textContent === label);
  const document = { head: new Element('head'), getElementById: () => null, createElement: tag => new Element(tag) };
  const fetch = async url => {
    if (url === '/fixture/manifest') return result(200, { version: installed });
    if (url === '/api/status') return result(200, {device:'X4'});
    if (url === '/api/settings') return result(200, []);
    if (url.startsWith('/download?')) {
      const path = new URL(url, 'https://reader.invalid').searchParams.get('path');
      if (path.endsWith('/config.json')) return result(200, {sleep_width:'480',sleep_height:'800'});
      if (path.endsWith('/token.json') && profile !== 'signed-out') return result(200, { access_token: 'synthetic' });
      return result(404);
    }
    if (url.includes('/api/v1/crosspoint/reading/summary')) {
      if (pending) return pending;
      if (profile === 'offline') throw new TypeError('offline');
      return result(profile, {detail:{message:'synthetic profile error'}});
    }
    throw new Error('unexpected request ' + url);
  };
  const api = {fetchToSd: async () => ({}), writeFile: async () => {}, pluginFile: () => '/fixture/manifest', relay: async (method, url, headers, body) => {
    assert.equal(method, 'GET'); assert.equal(url, endpoint);
    assert.deepEqual(Object.keys(headers), []); assert.equal(body, '');
    calls.push(url);
    const release = releases.shift();
    if (release && typeof release === 'object') return await release;
    return {status: typeof release === 'string' ? 200 : 503, body:JSON.stringify({name:'ybx',version:release, url:'https://ybx.app/crosspoint-plugin/ybx-plugin.zip'})};
  }};
  Object.assign(api, caps);
  let mounted;
  vm.runInNewContext(js, { document, window:{}, fetch, URL, URLSearchParams, TextEncoder, TextDecoder,
    btoa, atob, Date, setTimeout, clearTimeout, console, CrossPoint: {registerPlugin: cb => { mounted = cb(root, api); }} });
  return { root, mounted, calls, button, text:() => [...root.all()].map(e => e.textContent).join('\n') };
}
for (const profile of ['signed-out', 401, 409, 503, 'offline']) {
  test('reader web panel keeps an independent updater: ' + profile, async () => {
    const p = panel({profile, installed:'1.7.2', releases:['1.7.3','1.7.3']});
    await p.mounted; await settle();
    assert.ok(p.button(checkLabel), 'Check must exist even when profile settings cannot render');
    await p.button(checkLabel).onclick();
    assert.equal(p.button(installLabel).hidden, false);
    assert.match(p.text(), /Доступна версия 1\.7\.3/);
    assert.equal(p.calls.length, 2, 'one public automatic + one user-requested metadata check');
    assert.equal([...p.root.all()].filter(e => e.textContent === checkLabel).length, 1);
  });
}
test('current version or no manifest response never shows an install offer', async () => {
  const p=panel({releases:[null,'1.7.3',null]}); await p.mounted; await settle();
  assert.ok(p.button(checkLabel)); assert.equal(p.button(installLabel).hidden, true);
  await p.button(checkLabel).onclick(); assert.match(p.text(), /последняя версия \(1\.7\.3\)/);
  await p.button(checkLabel).onclick(); assert.match(p.text(), /Не удалось проверить обновление/);
  assert.equal(p.button(installLabel).hidden, true);
});
test('a slow profile cannot postpone checking the installed plugin', async () => {
  let release; const pending = new Promise(resolve => {release = resolve;});
  const p=panel({profile:401,pending});
  try { await new Promise(resolve => setImmediate(resolve)); assert.ok(p.button(checkLabel)); }
  finally { release(result(401)); await p.mounted; await settle(); }
});

const archiveUrl = 'https://ybx.app/crosspoint-plugin/ybx-plugin.zip';
const manifest = (version, fields = {}) => ({status:200, body:JSON.stringify({name:'ybx',version,url:archiveUrl,...fields})});
function placements(p) {
  const feedback = [...p.root.all()].find(e => e.id === 'ybx-update-result');
  const heading = [...p.root.all()].find(e => e.textContent === 'Версия плагина YBX');
  const overview = heading.parent.parent;
  const top = overview.children[2];
  const footer = feedback.parent;
  const topGroup = overview.parent, bottomGroup = footer.parent;
  assert.equal(topGroup.parent, bottomGroup.parent);
  assert.ok(topGroup.parent.children.indexOf(topGroup) < topGroup.parent.children.indexOf(bottomGroup));
  assert.equal(bottomGroup.parent.children.at(-1), bottomGroup);
  assert.equal(footer.children.at(-2), feedback, 'feedback immediately precedes actions');
  assert.equal(footer.children.at(-1), p.button(checkLabel).parent);
  assert.equal(p.button(checkLabel).attributes['aria-describedby'], feedback.id);
  assert.equal(feedback.attributes['aria-live'], 'polite');
  return {feedback, top, installed:overview.children[1]};
}
for (const [name, installed, release, caps, expected, install] of [
  ['equal', '1.7.3','1.7.3',{},/последняя версия \(1\.7\.3\)/,false],
  ['newer 1.10 compared numerically', '1.7.3','1.10.1',{},/Доступна версия 1\.10\.1/,true],
  ['downgrade', '1.10.1','1.7.3',{},/Откат не предлагается/,false],
  ['unread local version', '', '1.7.3',{},/определить установленную версию/,false],
  ['invalid remote version', '1.7.3','stable',{},/Не удалось проверить/,false],
  ['unexpected metadata product', '1.7.3',manifest('1.9.1',{name:'ybx-native'}),{},/Не удалось проверить/,false],
  ['no stable artifact URL', '1.7.3',manifest('1.7.4',{url:null}),{},/Не удалось проверить/,false],
  ['status 503', '1.7.3',null,{},/Не удалось проверить/,false],
  ['old firmware no relay','1.7.2','1.7.3',{relay:undefined},/не поддерживает проверку/,false],
  ['old firmware no SD install','1.7.2','1.7.3',{fetchToSd:undefined},/не поддерживает установку/,false],
]) {
  test('automatic and manual status next to Check and on first screen: ' + name,async () => {
    const p=panel({installed, releases:[release, release], caps}); await p.mounted; await settle();
    const {top, feedback}=placements(p);
    for (const _ of [0,1]) {
      assert.match(feedback.textContent, expected); assert.equal(feedback.hidden,false);
      assert.equal(top.textContent,feedback.textContent);
      assert.equal(p.button(installLabel).hidden,!install);
      if (_ === 0) await p.button(checkLabel).onclick();
    }
  });
}
test('real click shows loading then error next to the check; does not offer stale install or double-check', async () => {
  let finish;
  const wait = new Promise(resolve=>{finish=resolve;});
  const p=panel({installed:'1.7.1', releases:['1.7.2',wait]});
  await p.mounted; await settle();
  const {feedback,top}=placements(p), check=p.button(checkLabel);
  assert.equal(p.button(installLabel).hidden,false);
  const pending=check.onclick(); await settle();
  assert.equal(feedback.textContent, 'Проверяем обновление…');
  assert.equal(top.textContent, feedback.textContent); assert.equal(check.disabled,true);
  assert.equal(p.button(installLabel).hidden,true);
  await check.onclick(); assert.equal(p.calls.length,2);
  finish({status:503,body:''}); await pending;
  assert.equal(check.disabled,false); assert.match(feedback.textContent,/Не удалось проверить/);
  assert.doesNotMatch(feedback.textContent,/последняя версия|Доступна версия/);
  assert.equal(p.button(installLabel).hidden,true);
});
test('new release → real install click → download failure reported beside controls without a write',async () => {
  let writes=0, attempts=0;
  const p=panel({installed:'1.7.1', releases:['1.7.2'],caps:{
    writeFile: async ()=>{writes++;},fetchToSd: async (url,path)=>{
      assert.equal(url,archiveUrl);assert.match(path,/\/update\.zip$/);attempts++;return {status:503};
    }}});
  await p.mounted; await settle();
  await p.button(installLabel).onclick();
  const {feedback,top}=placements(p);
  assert.equal(writes,0); assert.equal(attempts,1); assert.equal(top.textContent,feedback.textContent);
  assert.match(feedback.textContent,/Не удалось обновить: скачивание: HTTP 503/);
  assert.equal(p.button(checkLabel).disabled,false);
});
