// Check the files a reader can actually save, including after switching proof.
import assert from 'node:assert/strict';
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
    assert.equal(poster.length, 3);
    assert.ok(poster.every(image => image.alt.trim()), 'Describe all three marks');
    const sizes = await drawings(page.locator('#identity .identity-sizes img'));
    assert.deepEqual(sizes.map(image => image.width).sort(), [16, 16, 24, 24, 32, 32]);
    assert.ok(sizes.every(image => image.width === image.height &&
      image.width === image.nativeWidth && image.height === image.nativeHeight));
    const [header] = await drawings(page.locator('.mast .name img'));
    assert.equal(header.width, 24);
    assert.equal(header.height, 24);
    const icon = size => page.getByRole('button', { name: 'Download ' + size + ' px icon SVG' })
      .locator('img').getAttribute('src');
    assert.equal(header.src, await icon(24));
    assert.equal(await page.getAttribute('link[rel=icon]', 'href'), await icon(16));

    const proofs = new Set([poster[0].src]);
    for (const mode of ['ink', 'drawing', 'reverse']) {
      await proof.selectOption(mode);
      const images = await drawings(art);
      assert.equal(images.length, 3);
      proofs.add(images[0].src);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320, mode);
    }
    assert.equal(proofs.size, 4, 'Each proof should change the symbol');
    const reverse = await drawings(art);
    assert.equal(await files.count(), reverse.length);
    for (const [index, image] of reverse.entries()) {
      const [download] = await Promise.all([page.waitForEvent('download'), files.nth(index).click()]);
      assert.match(download.suggestedFilename(), /\.svg$/);
      const svg = await (await fetch(image.src)).text();
      assert.equal(await readFile(await download.path(), 'utf8'), svg, download.suggestedFilename());
    }
    await proof.selectOption('poster');
    assert.deepEqual(await drawings(art), poster);
  } finally {
    await page.close();
  }
}
