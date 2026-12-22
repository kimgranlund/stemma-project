// The same key presses must reach the same control or change the same curve in both hosts.
import assert from 'node:assert/strict';

function read(host, product) {
  return host.locator('#tool-palette').evaluate(async (bar, product) => {
    // The editor schedules a canvas redraw independently of the toolbar.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const el = document.activeElement;
    const get = name => document.querySelector('[data-value=' + name + ']').textContent;
    const session = product && window.stemma.session;
    const point = product ? [...session.state.selection].join() : get('point');
    const tool = bar.querySelector('[aria-pressed=true]');
    return {
      focus: el.dataset.tool ?? el.dataset.master ?? el.id,
      origin: el.dataset.focusBy,
      tool: tool.dataset.tool,
      labels: product ? [el.textContent, tool.textContent] : [get('focus'), get('tool')],
      point,
      x: product ? session.layer.paths.flatMap(path => path.points).find(p => p.id === point).x : Number(get('x')),
      edits: product ? session.state.undoStack.length : Number(get('edits')),
      curve: document.querySelector(product ? '#stage .outline-fill' : '.stage .outline-fill').getAttribute('d'),
    };
  }, product);
}

export async function checkKeyHosts(browser, base) {
  const page = () => browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const guide = await page(), editor = await page();
  const pages = [guide, editor], errors = [];
  const press = key => Promise.all(pages.map(p => p.keyboard.press(key)));
  try {
    for (const p of pages) {
      p.setDefaultTimeout(5000);
      p.on('pageerror', error => errors.push(error.message));
    }
    await Promise.all([guide.goto(base + '/design-system/?keys=right#keys'), editor.goto(base)]);
    await editor.waitForFunction(() => window.stemma?.session);
    await editor.evaluate(() => {
      const { canvas } = stemma.session;
      canvas.setGlyph('n');
      canvas.setMaster('m-bold');
      canvas.setSelection(['n16']);
    });

    const select = '#tool-palette [data-tool=select]';
    const command = process.platform === 'darwin' ? 'Meta' : 'Control';
    for (const via of ['tab', 'click']) {
      const sample = guide.frameLocator('#keys iframe[data-via=' + via + ']');
      await sample.locator('.stage .outline-fill').waitFor({ state: 'attached' });
      const hosts = [sample, editor];
      const tab = via === 'tab';
      const origin = tab ? 'keyboard' : 'pointer';
      const compare = async (focus, change = {}) => {
        const [actual, expected] = await Promise.all([read(sample, false), read(editor, true)]);
        assert.deepEqual(actual, expected, via + ' into Select differs from the editor');
        const { curve, labels, ...state } = actual;
        assert.ok(curve);
        assert.deepEqual(state, { focus, origin, tool: 'select', point: 'n16', x: 320, edits: 0, ...change });
        return curve;
      };
      if (tab) {
        await Promise.all([sample.locator('#enter').focus(), editor.locator(select).press('Shift+Tab')]);
        await press('Tab');
      } else {
        await Promise.all(hosts.map(host => host.locator(select).click()));
      }
      const original = await compare('select');
      await press('Tab');
      if (tab) await compare('m-bold');
      else await compare('select', { point: 'h17', x: 240 });
      await press('Shift+Tab');
      await compare('select');

      for (const route of ['right', 'shift', 'palette']) {
        if (route === 'palette') {
          await press(command + '+k');
          for (const host of hosts) await host.locator('#cmdk-input:focus').waitFor();
          await press('Escape');
          for (const host of hosts) await host.locator(select + ':focus').waitFor();
          await compare('select');
        }
        await press(route === 'shift' ? 'Shift+ArrowRight' : 'ArrowRight');
        if (tab) {
          assert.equal(await compare('lasso'), original);
          if (route === 'palette') {
            await press('Space');
            await compare('lasso', { tool: 'lasso' });
          } else await press('ArrowLeft');
        } else {
          assert.notEqual(await compare('select', { x: route === 'shift' ? 330 : 321, edits: 1 }), original);
          await press(command + '+z');
          assert.equal(await compare('select'), original);
        }
      }
    }
    assert.deepEqual(errors, []);
  } finally {
    await Promise.all(pages.map(p => p.close()));
  }
}
