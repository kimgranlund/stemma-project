#!/usr/bin/env node
// WebMCP smoke test (issue #363, docs/design/agent-tool-api.md "Doors"): the page offers its model tools on
// the browser's real WebMCP model context, and a browser agent's calls run as the web caller. Start the
// server first (npm start), or run npm run smoke:timing, which starts it and runs this too.
//   node scripts/webmcp-smoke.cjs [url]
// Checks, through document.modelContext itself (getTools and executeTool, the calls a browser agent makes):
// every tool the page names is registered, with its read-only or consequential hint (an edit only proposes, so it
// is neither; commit is consequential); an edit becomes a
// proposal that leaves the n as it was until the designer accepts it in the Decisions tab; removeOverlap,
// export and commit are refused to the page's agent.
//
// Source, checked 15 December 2026, by running it: Chrome for Testing 158.0.8127.88 (Playwright 1.63's
// Chromium, revision 1243; CI installs Playwright 1.66's, 160.0.8195.19, revision 1259) launched with --enable-blink-features=WebMCP exposes document.modelContext (interface
// ModelContext: registerTool, getTools, executeTool, ontoolchange, ontoolactivated, ontoolcancel) on a
// secure origin; 127.0.0.1 is one. registerTool(tool, { signal }) returns a promise and reads the tool's
// fields flat (description required; naturalLanguageProperties is ignored); executeTool(tool, input)
// resolves to execute's result as a JSON string, and rejects with an OperationError when execute throws.
// Without the switch the page has no model context and the smoke says so and fails.

const { chromium } = require('playwright');

(async () => {
  const url = process.argv[2] ?? 'http://localhost:5173/';
  const browser = await chromium.launch({ args: ['--enable-blink-features=WebMCP'] });
  const page = await browser.newPage({ viewport: { width: 1400, height: 860 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => (m.type() === 'error' || /WebMCP/.test(m.text())) && errors.push(m.text()));
  const fail = (msg) => { console.error('FAIL', msg); process.exitCode = 1; };
  try {
    await page.goto(url);
    await page.waitForFunction(() => window.stemma);
    const has = await page.evaluate(() => ({ context: 'modelContext' in document, secure: isSecureContext }));
    if (!has.context || !has.secure) { fail(`no WebMCP model context in this browser (${JSON.stringify(has)})`); return; }
    await page.waitForFunction(() => Array.isArray(window.stemma.webmcp), null, { timeout: 5000 }).catch(() => fail(`the page registered no tools: ${errors.join('; ')}`));

    const listed = await page.evaluate(async () => {
      const tools = await document.modelContext.getTools();
      const hint = (n) => tools.find((t) => t.name === n)?.annotations ?? null;
      return { names: tools.map((t) => t.name).sort(), page: [...(window.stemma.webmcp ?? [])].sort(), find: hint('find'), edit: hint('edit'), commit: hint('commit'), described: tools.every((t) => t.description && t.inputSchema && t.annotations) };
    });
    if (JSON.stringify(listed.names) !== JSON.stringify(listed.page) || !listed.names.length) fail(`registered ${listed.names.length} tools, the page names ${listed.page.length}`);
    else if (!listed.find?.readOnlyHint || listed.edit?.readOnlyHint !== false || listed.edit?.consequentialHint !== false || !listed.commit?.consequentialHint || !listed.described) fail(`hints or words: ${JSON.stringify(listed)}`);
    else console.log(`ok ${listed.names.length} tools registered on document.modelContext, find read-only, edit not, commit consequential`);

    /** Call one tool as a browser agent does; returns execute's result, parsed. */
    const call = (name, input) => page.evaluate(async ([name, input]) => {
      const tool = (await document.modelContext.getTools()).find((t) => t.name === name);
      return JSON.parse(await document.modelContext.executeTool(tool, input));
    }, [name, input]);
    const width = () => page.evaluate(() => { const s = stemma.session; return s.font.glyphs.n.layers[s.state.master].width; });

    const before = await width();
    const edit = await call('edit', { steps: [{ op: 'setWidth', args: { width: before + 40 }, glyph: 'n' }], why: 'Wider n' });
    await page.click('#tab-decisions');
    const shown = await page.locator('#proposals [data-accept]').first().waitFor({ timeout: 2000 }).then(() => page.locator('#proposals [data-accept]').count(), () => 0);
    if (edit.isError || !/"proposal":"\$p\d+"/.test(String(edit.content)) || await width() !== before || shown !== 1) fail(`edit: ${JSON.stringify({ edit, shown })}`);
    else {
      await page.click('#proposals [data-accept]');
      await page.waitForFunction((w) => stemma.session.font.glyphs.n.layers[stemma.session.state.master].width === w, before + 40, { timeout: 2000 })
        .then(() => console.log('ok the page agent\'s edit waited as a proposal and applied when accepted'), () => fail('accepting the proposal did not widen the n'));
    }

    for (const [name, input, refusal] of [
      ['edit', { steps: [{ op: 'removeOverlap', args: {}, glyph: 'n' }], why: 'Merge' }, /a web page may not run removeOverlap/],
      ['project', { action: 'export', format: 'otf' }, /a web page may not write a font file/],
      ['commit', {}, /a web page proposes; the designer accepts/],
    ]) {
      const r = await call(name, input);
      if (!r.isError || !refusal.test(String(r.content))) fail(`${name} ${JSON.stringify(input)} was not refused: ${JSON.stringify(r)}`);
      else console.log(`ok ${name}${input.action ? ` ${input.action}` : input.steps ? ` ${input.steps[0].op}` : ''} refused to the page's agent`);
    }
    if (errors.length) fail(`page errors: ${errors.join('; ')}`);
  } catch (err) {
    fail(err.message);
  } finally {
    await browser.close();
  }
})();
