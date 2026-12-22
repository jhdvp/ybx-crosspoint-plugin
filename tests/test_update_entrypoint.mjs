import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

// Execute the complete CrossPoint.registerPlugin callback with a synthetic reader.
// Never contact firmware or a provider, and never read a real token or SD card.
const js = readFileSync('src/ybx.crosspoint-plugin/plugin.js', 'utf8');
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
function panel({ profile = 'signed-out', installed = '1.7.3', releases = ['1.7.3'], pending, caps = {}, fixtureFetch, win = {} } = {}) {
  const root = new Element('root'), calls = [];
  const button = label => [...root.all()].find(e => e.tag === 'button' && e.textContent === label);
  const document = { head: new Element('head'), getElementById: () => null, createElement: tag => new Element(tag) };
  const fetch = async (url, options) => {
    const fixture = await fixtureFetch?.(url, options);
    if (fixture !== undefined) return fixture;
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
  vm.runInNewContext(js, { document, window:win, fetch, URL, URLSearchParams, TextEncoder, TextDecoder,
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

const deferred = () => {
  let resolve;
  const promise = new Promise(r => {resolve = r;});
  return {promise, resolve};
};
// A complete synthetic SD + ZIP reader. Snapshot first; delaying a parse must
// return the old bytes, not the current map. No reader/account/network access.
function sdFixture({delayRead = false, failFirstWrite = false} = {}) {
  const files=['manifest.json','device.json','plugin.json','plugin.js','config.json','README.md','icon.png'];
  const makeRelease = v => new Map(files.map(name => {
    let content = name+' '+v;
    if (name === 'manifest.json') content=JSON.stringify({name:'ybx',version:v,files});
    if (name === 'plugin.json') content=JSON.stringify({id:'ybx',version:v,files});
    if (name === 'device.json') {
      const host = v === '1.7.3' ? 'emy.ybx.app' : 'my.ybx.app';
      content=JSON.stringify({browse:{lists:[{url:'https://'+host+'/catalog?v='+v}]},auth:{type:'device_code'},events:{}});
    }
    if (name === 'config.json') content=JSON.stringify({sleep_width:'480',sleep_height:'800',fixture:true});
    return [name,Buffer.from(content)];
  }));
  const sd=makeRelease('1.7.3'), next=makeRelease('1.7.4'), parked=deferred(), resume=deferred(), loaded=deferred();
  const writes=[];
  sd.set('token.json',Buffer.from('{"disconnected":true}'));
  sd.set('server-preference.json',Buffer.from('{"mode":"main"}'));
  const win = {JSZip:{loadAsync:async () => {loaded.resolve(); return {files:Object.fromEntries(
    [...next].map(([name, bytes])=>['ybx/'+name,{name:'ybx/'+name,dir:false,async:async () => new Uint8Array(bytes)}]))
  };}}};
  const fixtureFetch = async (url) => {
    if (url === '/fixture/manifest') return result(200, JSON.parse(sd.get('manifest.json')));
    if (url === '/delete') return result(200);
    if (!url.startsWith('/download?')) return undefined;
    const path = new URL(url,'https://reader.invalid').searchParams.get('path'), name=path.split('/').at(-1);
    const bytes = sd.get(name);
    if (!bytes) return result(404);
    // Binary-backup reads should not stall, only the first startup RMW.
    return {ok:true,status:200,arrayBuffer:async () => Uint8Array.from(bytes).buffer,json:async () => {
      if (name === 'device.json' && delayRead) {
        delayRead=false; parked.resolve(); await resume.promise;
      }
      return JSON.parse(bytes);
    }};
  };
  const p=panel({releases:['1.7.4','1.7.4'],win,fixtureFetch,caps:{
    fetchToSd:async () => {sd.set('update.zip',Buffer.from('synthetic')); return {status:200};},
    writeFile:async (path,data) => {
      const name=path.split('/').at(-1);writes.push(name);sd.set(name,Buffer.from(data,'base64'));
      if (failFirstWrite && name === 'plugin.json') {failFirstWrite=false;throw new Error('synthetic partial write');}
    }
  }});
  return {p,sd,writes,parked,resume,loaded,version:()=>JSON.parse(sd.get('manifest.json')).version,
    catalog:()=>JSON.parse(sd.get('device.json')).browse.lists[0].url};
}
test('startup stale device read cannot overwrite a successfully installed release',async () => {
  const {p, sd, writes, parked,resume,loaded,version,catalog}=sdFixture({delayRead:true});
  await parked.promise; await settle();
  assert.equal(p.button(installLabel).hidden,false);
  const installing=p.button(installLabel).onclick();
  try {
    await loaded.promise; await settle();
    assert.equal(version(),'1.7.3', 'install must wait for old device read + write before its own backup');
    assert.equal(p.button(checkLabel).disabled,true);
  } finally {
    resume.resolve(); await installing; await p.mounted;
  }
  assert.equal(version(),'1.7.4'); assert.match(catalog(),/my\.ybx\.app\/catalog\?v=1\.7\.4/);
  assert.equal(JSON.parse(sd.get('plugin.json')).version,'1.7.4');
  assert.match(placements(p).feedback.textContent,/Обновлено до 1\.7\.4/);
  assert.ok(!writes.includes('config.json') && !writes.includes('token.json'));
  assert.equal(JSON.parse(sd.get('config.json')).fixture,true);
  await p.button(checkLabel).onclick();
  assert.match(placements(p).feedback.textContent,/последняя версия \(1\.7\.4\)/);
  assert.equal(p.button(installLabel).hidden,true);
});
test('failed SD write rolls back the exact snapshot; a second explicit click can succeed',async () => {
  const {p,sd,writes,version,catalog}=sdFixture({failFirstWrite:true});
  await p.mounted;await settle();
  const before=new Map(sd);
  await p.button(installLabel).onclick();
  assert.match(placements(p).feedback.textContent,/Не удалось обновить:.*старые файлы восстановлены/);
  assert.equal(version(),'1.7.3');assert.match(catalog(),/v=1\.7\.3/);
  for (const [name,bytes] of before) assert.deepEqual(sd.get(name),bytes,name);
  assert.equal(p.button(installLabel).disabled,false);
  await p.button(installLabel).onclick();
  assert.equal(version(),'1.7.4');assert.match(catalog(),/v=1\.7\.4/);
  assert.equal(p.button(installLabel).hidden,true);assert.ok(!writes.includes('token.json'));
});
