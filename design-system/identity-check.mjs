// Check the files a reader can actually save, including after switching proof.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

async function drawings(images) {
  const sources = await images.evaluateAll(nodes => Promise.all(nodes.map(async img => {
    await img.decode();
    return { src: img.currentSrc, alt: img.alt, width: img.width, height: img.height,
      nativeWidth: img.naturalWidth, nativeHeight: img.naturalHeight };
  })));
  for (const image of sources) {
    assert.match(image.src, /^data:image\/svg\+xml[;,]/);
    assert.ok(image.width && image.height, 'Hidden artwork');
  }
  return sources;
}

// Fingerprints from the approved Inter Medium SVGs, independent of the renderer.
async function checkArtwork(image, digest) {
  const source = await (await fetch(image.src)).text();
  assert.equal(createHash('sha256').update(source).digest('hex'), digest, image.alt);
}

async function checkDownload(page, button, image, filename) {
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
  assert.equal(download.suggestedFilename(), filename);
  const svg = await (await fetch(image.src)).text();
  assert.equal(await readFile(await download.path(), 'utf8'), svg, filename);
}

export async function checkIdentity(browser, base) {
  const page = await browser.newPage({ viewport: { width: 320, height: 840 } });
  page.setDefaultTimeout(5000);
  try {
    await page.goto(base + '/design-system/#identity');
    const proof = page.locator('#identity-proof');
    const art = page.locator('#identity .identity-art img');
    const files = page.locator('#identity .identity-files button');
    assert.equal(await proof.inputValue(), 'poster');
    const poster = await drawings(art);
    assert.equal(poster.length, 4);
    assert.ok(poster.every(image => image.alt.trim()), 'Describe each drawing');
    await checkArtwork(poster[0], '1983c08413064b7c9644d130ccb1829a84b1871ded8ad8e6a2b04a917eec0f6c');
    await checkArtwork(poster[3], '31eed61674203eba1cda1b4cf17b272e939db7325c7d5dd3205c7b18815bce60');
    const [compact, ...sizes] = await drawings(page.locator('#identity .identity-sizes img'));
    assert.deepEqual(sizes.map(image => image.width).sort(), [16, 16, 24, 24, 32, 32]);
    assert.ok(sizes.every(image => image.width === image.height &&
      image.width === image.nativeWidth && image.height === image.nativeHeight));
    await checkArtwork(compact, 'cbaef70623ee6ebba1d407340fae0584b51c3407b4a7bfc191c64950c808ae4b');
    assert.equal(compact.height, 20);
    const header = page.getByRole('link', { name: 'Stemma', exact: true }).locator('svg');
    assert.equal(await header.getAttribute('viewBox'), '0 0 387 128');
    assert.equal(await header.locator('g[transform^="translate(140 87.2)"] path').count(), 6);
    const icon = size => page.getByRole('button', { name: 'Download ' + size + ' px icon SVG' })
      .locator('img').getAttribute('src');
    assert.equal(await page.getAttribute('link[rel=icon]', 'href'), await icon(16));

    const names = ['logo', 'mark', 'icon', 'wordmark'];
    assert.equal(await files.count(), names.length);
    const proofs = new Set();
    for (const mode of ['poster', 'ink', 'drawing', 'reverse']) {
      await proof.selectOption(mode);
      const images = await drawings(art);
      assert.equal(images.length, names.length);
      proofs.add(images[0].src);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320, mode);
      // Exercise every logo and all four reverse files without triggering the rapid-download limit.
      await checkDownload(page, files.first(), images[0], `stemma-logo-${mode}.svg`);
      if (mode !== 'reverse') continue;
      for (let index = 1; index < names.length; index++) {
        await checkDownload(page, files.nth(index), images[index], `stemma-${names[index]}-${mode}.svg`);
      }
    }
    assert.equal(proofs.size, 4, 'Each proof should change the logo');
    await checkDownload(page, page.getByRole('button', { name: 'Download 16 px logo SVG' }), compact, 'stemma-logo-16.svg');
    await proof.selectOption('poster');
    assert.deepEqual(await drawings(art), poster);
  } finally {
    await page.close();
  }
}
