// Compare the captured faces and casts with actual editor controls in the same environment.
import assert from 'node:assert/strict';
import { openPane } from '../scripts/smoke-panes.cjs';

export async function checkSurfaces(browser, base) {
  const guide = await browser.newPage(), editor = await browser.newPage();
  const url = base + '/design-system/';
  const errors = [];
  const scene = guide.locator('#surface-demo');
  const top = name => scene.locator('[data-top=' + name + ']').press('Enter');
  const read = target => target.evaluate(el => {
    const css = getComputedStyle(el);
    return [css.backgroundColor, css.borderRightColor, css.boxShadow];
  });
  const compare = async (part, selector = part) => {
    assert.deepEqual(await read(scene.locator(part)), await read(editor.locator(selector)), part);
  };
  try {
    for (const page of [guide, editor]) {
      page.setDefaultTimeout(5000);
      page.on('pageerror', error => errors.push(error.message));
    }
    await Promise.all([guide.goto(url + '?surface=canvas#surfaces'), editor.goto(base)]);
    await editor.waitForFunction(() => window.stemma?.session);
    await editor.evaluate(() => {
      const { canvas } = stemma.session;
      canvas.setGlyph('n');
      canvas.setMaster('m-bold');
      canvas.setSelection(['n16']);
    });
    await openPane(editor, 'selection');
    const outline = () => scene.locator('.outline').first().getAttribute('d');
    const start = await outline();
    assert.equal((await read(scene.locator('.surface-scene')))[0], (await read(editor.locator('html')))[0]);
    await top('panel');
    await compare('.left-pane', '#left-pane');
    await top('field');
    await compare('.field-in', '#inspector .field-in:has([data-axis=y])');
    await top('apply');
    const apply = guide.locator('#proposal [data-act=accept]');
    await apply.hover();
    await guide.mouse.down();
    assert.deepEqual(await read(scene.locator('button.primary')), await read(apply));
    await guide.mouse.move(0, 0);
    await guide.mouse.up();

    await editor.setViewportSize({ width: 800, height: 880 });
    await openPane(editor, 'selection');
    await top('floating');
    await compare('.left-pane', '.layout.narrow > #left-pane');
    await top('menu');
    await editor.locator('#canvas-wrap .view-menu summary').click();
    await compare('.menu-items', '#view-parts');
    await editor.keyboard.press('Escape');
    await editor.locator('#cmdk-open').click();
    await editor.locator('#cmdk[open]').waitFor();
    await top('palette');
    assert.equal(start, await outline());
    const palette = scene.locator('.cmdk');
    const line = scene.getByRole('checkbox');
    const size = () => palette.evaluate(el => [el.offsetWidth, el.offsetHeight]);
    const first = await size();
    await line.check();
    assert.equal((await read(palette))[2], 'none');
    assert.deepEqual(await size(), first);
    assert.equal(guide.url(), url + '?surface=palette.line#surfaces');
    await guide.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: link => { window.copiedSurface = link; } },
    }));
    await scene.locator('[data-copy-layer]').click();
    assert.equal(await guide.evaluate(() => window.copiedSurface), guide.url());
    await guide.reload();
    await scene.locator('.cmdk').waitFor();
    assert.ok(await line.isChecked());
    await line.uncheck();
    for (const colorScheme of ['light', 'dark']) {
      for (const contrast of ['no-preference', 'more']) {
        await Promise.all([guide, editor].map(p => p.emulateMedia({ colorScheme, contrast })));
        await guide.waitForFunction(more => document.querySelector('#surface-demo [type=checkbox]').disabled === more, contrast === 'more');
        await compare('.cmdk', '#cmdk');
        const backdrop = await editor.locator('#cmdk').evaluate(el => getComputedStyle(el, '::backdrop').backgroundColor);
        assert.equal((await read(scene.locator('.surface-scrim')))[0], backdrop);
        assert.match(await scene.locator('dl').innerText(), /--overlay-backdrop → --scrim/);
        assert.equal((await read(palette))[2] === 'none', contrast === 'more');
        assert.deepEqual(await size(), first);
      }
    }
    if (browser.browserType().name() === 'chromium') {
      await guide.emulateMedia({ contrast: 'no-preference', forcedColors: 'active' });
      await scene.locator('.kicker').filter({ hasText: 'Forced colours' }).waitFor();
      assert.equal((await read(palette))[2], 'none');
      assert.ok(await line.isDisabled());
      assert.deepEqual(await size(), first);
    }
    await guide.setViewportSize({ width: 320, height: 820 });
    for (const step of ['palette', 'menu', 'floating', 'apply', 'field', 'panel', 'canvas']) {
      await scene.locator('[data-top=' + step + '][aria-pressed=true]').waitFor();
      assert.ok(await scene.evaluate(el => el.scrollWidth <= el.clientWidth), step);
      const roles = await scene.locator('[data-foundation]').evaluateAll(nodes => nodes.map(n => n.dataset.foundation));
      for (const role of roles) assert.equal(await guide.locator('#inventory-list [data-foundation="' + role + '"]').count(), 1, role);
      if (step !== 'canvas') await scene.locator('[data-peel]').press('Enter');
    }
    await guide.goto(url + '?surface=palette.unknown#surfaces');
    await scene.locator('[data-top=floating][aria-pressed=true]').waitFor();
    assert.match(await scene.locator('[role=status]').innerText(), /Unknown layer/);
    assert.deepEqual(errors, []);
  } finally {
    await guide.close();
    await editor.close();
  }
}
