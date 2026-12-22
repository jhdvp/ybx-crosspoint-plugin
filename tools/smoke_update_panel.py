"""Optional offline UI smoke: pip install playwright; use system CHROMIUM or Playwright Chromium."""
import os
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
FIXTURE = """() => {
  const response = (body, status=200) => new Response(JSON.stringify(body), {status});
  window.fetch = async u => {
    const path = String(u);
    if (path === '/fixture-manifest') return response({version:'1.7.3'});
    if (path === '/api/settings') return response([]);
    if (path === '/api/status') return response({device:'X4'});
    if (path.includes('config.json')) return response({sleep_width:'480',sleep_height:'800'});
    if (path.includes('/download?')) return response({},404);
    throw Error('No external network in fixture');
  };
  const archive = 'https://ybx.app/crosspoint-plugin/ybx-plugin.zip';
  let queries = 0;
  window.CrossPoint = {registerPlugin: callback => {
    window.booted = callback(document.querySelector('main'), {
      pluginFile: () => '/fixture-manifest', writeFile: () => {}, fetchToSd: () => {},
      relay: async (method, url, headers, body) => {
        if (method !== 'GET' || url !== 'https://ybx.app/crosspoint-plugin/latest.json' ||
          Object.keys(headers).length || body) throw Error('unexpected metadata request');
        if (++queries === 1) return {status:200,body:JSON.stringify({name:'ybx',version:'1.7.3',url:archive})};
        return await new Promise(r => {window.resolveCheck=(version) => r(
          version ? {status:200,body:JSON.stringify({name:'ybx',version,url:archive})} : {status:503,body:''});});
      }
    });
  }};
}"""


def run():
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM") or None)
        for width, height in [(320, 480), (390, 844)]:
            page = browser.new_page(viewport={"width": width, "height": height})
            page.route("**/*", lambda route: route.abort())
            page.set_content('<main></main>')
            page.evaluate(FIXTURE)
            page.add_script_tag(path=str(ROOT / 'src/ybx.crosspoint-plugin/plugin.js'))
            page.evaluate('window.booted')
            check = page.get_by_role('button', name='Проверить обновление', exact=True)
            install = page.get_by_role('button', name='Обновить', exact=True)
            result = page.locator('#ybx-update-result')
            top = page.get_by_text('Установлена последняя версия (1.7.3).', exact=True).first
            assert 0 <= top.bounding_box()['y'] < height
            assert result.inner_text() == top.inner_text() and not install.is_visible()
            # Push controls away even on the short signed-out panel; this models
            # any height of profile without enabling network or changing its state.
            page.locator('.ybx-section').filter(has_text='После входа здесь появятся').evaluate(
                "(node) => node.style.minHeight = '150vh'")
            check.scroll_into_view_if_needed()
            for value, expected in [('1.7.4', 'Доступна версия 1.7.4'), (None, 'Не удалось проверить')]:
                check.click()
                assert check.is_disabled() and result.inner_text() == 'Проверяем обновление…'
                page.wait_for_function("typeof window.resolveCheck === 'function'")
                page.evaluate("(v) => {const fn=window.resolveCheck; delete window.resolveCheck; fn(v)}", value)
                page.wait_for_function("!document.querySelector('[aria-describedby=ybx-update-result]').disabled")
                rect, button = result.bounding_box(), check.bounding_box()
                assert expected in result.inner_text()
                bottom = page.locator('.ybx-section').filter(has=check)
                assert 'Установлена версия 1.7.3.' in bottom.inner_text()
                assert page.evaluate('window.scrollY') > height / 2, 'must not jump to top'
                assert 0 <= rect['y'] and rect['y'] + rect['height'] <= height, (rect, height)
                assert 0 <= button['y'] < height
                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'no horizontal scroll'
                assert install.is_visible() == bool(value)
            print(f'{width}x{height}: top version, in-viewport click/loading/update/error, no jump or overflow: PASS')
            page.close()
        browser.close()


if __name__ == '__main__':
    run()
