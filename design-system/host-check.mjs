// Check the same action, in the same component, under the editor's actual pane constraints.
import assert from 'node:assert/strict';

async function measure(host, selector, name) {
  const button = host.getByRole('button', { name, exact: true }).and(host.locator(selector));
  await button.focus();
  return button.evaluate(node => {
    const css = getComputedStyle(node);
    const rect = node.getBoundingClientRect();
    const container = node.closest('.decision, .proposal');
    const card = container.getBoundingClientRect();
    return {
      text: container.innerText, cardWidth: card.width,
      width: rect.width, height: rect.height, left: rect.left - card.left, top: rect.top - card.top,
      padding: css.padding, font: css.font, radius: css.borderRadius, face: css.backgroundColor,
      ink: css.color, outline: css.outline, focus: node.matches(':focus-visible'), disabled: node.disabled,
    };
  });
}

export async function checkHosts(browser, base) {
  const page = () => browser.newPage({ viewport: { width: 1440, height: 900 } });
  const guide = await page(), editor = await page();
  const pages = [guide, editor];
  try {
    for (const p of pages) p.setDefaultTimeout(4000);
    await Promise.all([guide.goto(base + '/design-system/'), editor.goto(base)]);
    await editor.waitForFunction(() => window.stemma?.chat);
    await editor.evaluate(() => {
      stemma.layout.selectTab('chat');
      stemma.session.canvas.setMaster('m-bold');
      stemma.session.tools.edit([
        { op: 'moveNodes', args: { ids: ['n7', 'n16'], dx: 0, dy: 60, keepHandles: true } },
      ], { why: 'Raise the shoulder by 60 units.', propose: true });
    });
    const chat = [guide.locator('#card'), editor.locator('#chat')];
    const decisions = pages.map(p => p.locator('#proposals'));
    const compare = async (hosts, selector, label) => {
      const [sample, product] = await Promise.all(hosts.map(host => measure(host, selector, label)));
      assert.deepEqual(sample, product, label + ' differs from the editor');
      assert.ok(sample.focus && !sample.disabled, label + ' needs keyboard focus');
    };
    async function widths(check) {
      for (const width of [280, 360, 480]) {
        await guide.locator('.demo').evaluate((grid, px) => grid.style.gridTemplateColumns = '1fr ' + px + 'px', width);
        await editor.evaluate(px => stemma.layout.setWidth('right', px), width);
        for (const pane of [guide.locator('.inspector'), editor.locator('#right-pane')]) {
          assert.equal((await pane.boundingBox()).width, width);
          assert.ok(await pane.evaluate(el => el.scrollWidth <= el.clientWidth), 'overflow at ' + width);
        }
        await check();
      }
    }

    const apply = () => compare(chat, '.decision.full.open [data-act=accept]', 'Apply');
    await widths(async () => {
      await apply();
      await compare(chat, '.decision.full.open [data-act=reject]', 'Reject');
      await compare(chat, '.decision.full.open [data-act=show]', 'In Decisions');
    });
    // Prove a guide-only inset change fails even with the same control height.
    const drift = await guide.addStyleTag({ content: '#card [data-act=accept] { padding-left: 1px }' });
    await assert.rejects(apply, /Apply differs from the editor/);
    await drift.evaluate(style => style.remove());

    for (const p of pages) {
      await p.press('[data-act=show]', 'Enter');
      await p.waitForSelector('#proposals [data-accept]:focus');
    }
    await widths(async () => {
      await compare(decisions, '[data-reject]', 'Reject');
      await compare(decisions, '[data-accept]', 'Accept');
    });
    // Hold Space on the focused primary action before releasing to commit.
    for (const p of pages) await p.keyboard.down('Space');
    await compare(decisions, '[data-accept]:active', 'Accept');
    for (const p of pages) await p.keyboard.up('Space');
    // The editor stays in Decisions. The guide returns to the chat card.
    await editor.press('#tab-chat', 'Enter');
    await widths(() => compare(chat, '.decision.link.decided [data-act=undo]', 'Undo'));
    for (const host of chat) {
      await host.locator('[data-act=undo]').press('Space');
      await host.locator('.decision.undone').waitFor();
    }
  } finally {
    await Promise.all(pages.map(p => p.close()));
  }
}
