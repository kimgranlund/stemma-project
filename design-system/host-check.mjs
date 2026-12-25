// Check the same action, in the same component, under the editor's actual pane constraints.
import assert from 'node:assert/strict';

async function measure(host, selector, name) {
  const button = host.getByRole('button', { name, exact: true }).and(host.locator(selector));
  await button.focus();
  return button.evaluate(node => {
    const css = getComputedStyle(node);
    const rect = node.getBoundingClientRect();
    const container = node.closest('.decision, .proposal') ?? node;
    const icon = node.querySelector('.icon');
    const mask = icon && getComputedStyle(icon);
    const card = container.getBoundingClientRect();
    return {
      text: container.innerText, cardWidth: card.width,
      icon: mask && [mask.maskImage, mask.width, mask.height],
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
    const specimen = guide.locator('#specimen');
    async function inspect(control, state, target, selector, label) {
      await guide.locator('#matches [data-control=' + control + ']').press('Enter');
      await guide.locator('#variants [data-state="' + state + '"]').press('Enter');
      await compare([specimen, target], selector, label);
    }
    async function widths(check) {
      for (const width of [280, 360, 480]) {
        await guide.locator('.demo').evaluate((grid, px) => grid.style.gridTemplateColumns = '1fr ' + px + 'px', width);
        await editor.evaluate(px => stemma.layout.setWidth('right', px), width);
        for (const pane of [guide.locator('#proposal .review-panel'), editor.locator('#right-pane')]) {
          assert.equal((await pane.boundingBox()).width, width);
          assert.ok(await pane.evaluate(el => el.scrollWidth <= el.clientWidth), 'overflow at ' + width);
        }
        await check(width);
      }
    }

    const applySelector = '.decision.full.open [data-act=accept]';
    const apply = () => compare(chat, applySelector, 'Apply');
    await widths(async width => {
      await inspect('apply', width, chat[1], applySelector, 'Apply');
      await apply();
      await compare(chat, '.decision.full.open [data-act=reject]', 'Reject');
      await compare(chat, '.decision.full.open [data-act=show]', 'In Decisions');
    });
    // Prove a guide-only inset change fails even with the same control height.
    const drift = await guide.addStyleTag({ content: '#card [data-act=accept] { padding-left: 1px }' });
    await assert.rejects(apply, /Apply differs from the editor/);
    await drift.evaluate(style => style.remove());

    for (const host of chat) await host.locator('[data-act=show]').press('Enter');
    for (const host of decisions) await host.locator('[data-accept]:focus').waitFor();
    await widths(async width => {
      await inspect('accept', width, decisions[1], '[data-accept]', 'Accept');
      await compare(decisions, '[data-reject]', 'Reject');
      await compare(decisions, '[data-accept]', 'Accept');
    });
    // Hold Space on the focused primary action before releasing to commit.
    for (const p of pages) await p.keyboard.down('Space');
    await compare(decisions, '[data-accept]:active', 'Accept');
    for (const p of pages) await p.keyboard.up('Space');
    // The editor stays in Decisions. The guide returns to the chat card.
    await editor.press('#tab-chat', 'Enter');
    await widths(async width => {
      const undo = '.decision.link.decided [data-act=undo]';
      if (width === 360) await inspect('undo', 'applied', chat[1], undo, 'Undo');
      await compare(chat, undo, 'Undo');
    });
    await inspect('toolbar', 'edited', editor.locator('header.bar'), '.icon-btn', 'Undo');
    for (const host of chat) {
      await host.locator('[data-act=undo]').press('Space');
      await host.locator('.decision.undone').waitFor();
    }
  } finally {
    await Promise.all(pages.map(p => p.close()));
  }
}
