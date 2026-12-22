// Two peaks, study 06 A at 62. The same paths supply the proofs and standalone SVGs.
const paper = '#f8f2e4';
const ink = '#161815';
const red = '#eb4719';
const spine = 'M26.6 8.8 Q12.2 1.6 8.6 6.95 Q5 12.3 16 16 Q27 19.7 23.4 25.05 Q19.8 30.4 5.4 23.2';
const shoulder = 'M26.6 8.8 L12.2 1.6 L8.6 6.95';
// Exponent 4, inset one unit. Keep the original 32 cubic spans.
const frame = 'M31,16' +
  'C31 16.9817 31.0022 17.9639 30.9941 18.9825' +
  'C30.9861 20.0011 30.9704 21.0591 30.8916 22.1683' +
  'C30.8128 23.2775 30.6712 24.446 30.3336 25.5774' +
  'C29.9961 26.7089 29.439 27.7879 28.6134 28.6134' +
  'C27.7879 29.439 26.7089 29.9961 25.5774 30.3336' +
  'C24.446 30.6712 23.2775 30.8128 22.1683 30.8916' +
  'C21.0591 30.9704 20.0011 30.9861 18.9825 30.9941' +
  'C17.9639 31.0022 16.9817 31 16 31' +
  'C15.0183 31 14.0361 31.0022 13.0175 30.9941' +
  'C11.9989 30.9861 10.9409 30.9704 9.8317 30.8916' +
  'C8.7225 30.8128 7.554 30.6712 6.4226 30.3336' +
  'C5.2911 29.9961 4.2121 29.439 3.3866 28.6134' +
  'C2.561 27.7879 2.0039 26.7089 1.6664 25.5774' +
  'C1.3288 24.446 1.1872 23.2775 1.1084 22.1683' +
  'C1.0296 21.0591 1.0139 20.0011 1.0059 18.9825' +
  'C0.9978 17.9639 1 16.9817 1 16' +
  'C1 15.0183 0.9978 14.0361 1.0059 13.0175' +
  'C1.0139 11.9989 1.0296 10.9409 1.1084 9.8317' +
  'C1.1872 8.7225 1.3288 7.554 1.6664 6.4226' +
  'C2.0039 5.2911 2.561 4.2121 3.3866 3.3866' +
  'C4.2121 2.561 5.2911 2.0039 6.4226 1.6664' +
  'C7.554 1.3288 8.7225 1.1872 9.8317 1.1084' +
  'C10.9409 1.0296 11.9989 1.0139 13.0175 1.0059' +
  'C14.0361 0.9978 15.0183 1 16 1' +
  'C16.9817 1 17.9639 0.9978 18.9825 1.0059' +
  'C20.0011 1.0139 21.0591 1.0296 22.1683 1.1084' +
  'C23.2775 1.1872 24.446 1.3288 25.5774 1.6664' +
  'C26.7089 2.0039 27.7879 2.561 28.6134 3.3866' +
  'C29.439 4.2121 29.9961 5.2911 30.3336 6.4226' +
  'C30.6712 7.554 30.8128 8.7225 30.8916 9.8317' +
  'C30.9704 10.9409 30.9861 11.9989 30.9941 13.0175' +
  'C31.0022 14.0361 31 15.0183 31 16Z';

function svg(label, width, height, box, art) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${box}" role="img" aria-label="${label}">${art}</svg>`;
}

function point(x, y, r, fill) {
  return `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"/>`;
}

function stroke(path, width, colour) {
  return `<path d="${path}" fill="none" stroke="${colour}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;
}

function pair(part) {
  return part + `<g transform="rotate(180 16 16)">${part}</g>`;
}

function construction(width) {
  const blue = '#243ec2';
  const polygon = shoulder + ' L5 12.3 L16 16';
  const nodes = point(26.6, 8.8, .34, blue) + point(8.6, 6.95, .34, blue);
  const controls = point(12.2, 1.6, .32, blue) + point(5, 12.3, .32, blue);
  return stroke(spine, width, '#adc6d3') + stroke(spine, .12, blue) +
    pair(stroke(polygon, .09, blue) + nodes + controls) + point(16, 16, .38, blue);
}

// Each row gives the spine width, handle width and off-curve radius on a 32-unit grid.
const optics = {
  16: [3.45, 1.4, 1.58], 24: [2.95, 1, 1.25], 32: [2.45, .78, 1.13], 640: [2.45, .42, .96],
};

function markArt(icon, proof, size = 640) {
  const [width, handle, radius] = optics[size];
  const drawing = proof === 'drawing';
  const ground = { poster: paper, ink: 'white', reverse: ink, drawing: '#f1f2f2' }[proof];
  const primary = { poster: red, ink, reverse: paper, drawing: '#e8e9e7' }[proof];
  const field = icon ? primary : ground;
  const curve = icon ? ground : primary;
  const nodes = proof === 'poster' ? ink : curve;
  const handles = pair(stroke(shoulder, handle, nodes) + point(12.2, 1.6, radius, nodes));
  const tip = width / 2 + .05;
  const ends = point(26.6, 8.8, tip, nodes) + point(5.4, 23.2, tip, nodes);
  const joint = point(16, 16, width * .54, nodes) + point(16, 16, width * .54 * .44, field);
  const strokes = drawing ? construction(width) : handles + stroke(spine, width, curve) + ends + joint;
  const scale = icon ? (size === 16 ? .82 : .785) : (drawing ? .86 : .93);
  const offset = 16 * (1 - scale);
  const tile = icon ? `<path fill="${field}" d="${frame}"/>` : '';
  return tile + `<g transform="translate(${offset} ${offset}) scale(${scale})">${strokes}</g>`;
}

function mark(icon, proof, size = 640) {
  const art = markArt(icon, proof, size);
  return svg(icon ? 'Stemma icon' : 'Stemma Two peaks', size, size, '0 0 32 32', art);
}

// Inter Medium 3.12 outlines, 2816 units per em. All artwork remains independent of installed fonts.
const outlines = {
  S: 'M1342 1510H1640C1631 1838 1341 2076 925 2076C514 2076 199 1841 199 1488C199 1203 403 1036 732 947L974 881C1193 823 1362 751 1362 569C1362 369 1171 237 908 237C670 237 472 343 454 566H144C164 195 451 -34 910 -34C1391 -34 1668 219 1668 566C1668 935 1339 1078 1079 1142L879 1194C719 1235 506 1310 507 1506C507 1680 666 1809 918 1809C1153 1809 1320 1699 1342 1510Z',
  t: 'M918 1536H603V1904H304V1536H79V1296H304V389C303 110 516 -25 752 -20C847 -19 911 -1 946 12L892 259C872 255 835 246 787 246C690 246 603 278 603 451V1296H918Z',
  e: 'M863 -31C1198 -31 1435 134 1503 384L1220 435C1166 290 1036 216 866 216C610 216 438 382 430 678H1522V784C1522 1339 1190 1556 842 1556C414 1556 132 1230 132 758C132 281 410 -31 863 -31ZM431 902C443 1120 601 1309 844 1309C1076 1309 1228 1137 1229 902Z',
  m: 'M201 0H500V947C500 1154 645 1298 815 1298C981 1298 1096 1188 1096 1021V0H1394V979C1394 1164 1507 1298 1702 1298C1860 1298 1990 1210 1990 1002V0H2289V1030C2289 1381 2093 1556 1815 1556C1594 1556 1428 1450 1354 1286H1338C1271 1454 1130 1556 925 1556C722 1556 571 1455 507 1286H488V1536H201Z',
  a: 'M648 -34C902 -34 1045 95 1102 210H1114V0H1406V1020C1406 1467 1054 1556 810 1556C532 1556 276 1444 176 1164L457 1100C501 1209 613 1314 814 1314C1007 1314 1106 1213 1106 1039V1032C1106 923 994 925 718 893C427 859 129 783 129 434C129 132 356 -34 648 -34ZM713 206C544 206 422 282 422 430C422 590 564 647 737 670C834 683 1064 709 1107 752V554C1107 372 962 206 713 206Z',
};

// Origins after kerning. Only the larger setting has the five pair adjustments.
const display = [0, 1750.048, 2719.096, 4282.984, 6672.424, 9090.024];
const small = [0, 1812, 2843, 4497, 6985, 9473];

function lettering(proof, x, y, size, origins) {
  const scale = size / 2816;
  const colour = proof === 'reverse' ? paper : ink;
  const paths = [...'Stemma'].map((letter, i) =>
    `<path transform="translate(${origins[i].toFixed(4)} 0)" d="${outlines[letter]}"/>`).join('');
  return `<g transform="translate(${x} ${y}) scale(${scale} ${-scale})" fill="${colour}">${paths}</g>`;
}

function logo(proof) {
  const symbol = `<g transform="scale(4)">${markArt(false, proof)}</g>`;
  return svg('Stemma', 387, 128, '0 0 387 128', symbol + lettering(proof, 140, 87.2, 64, display));
}

function smallLogo() {
  const symbol = `<g transform="translate(0 2) scale(.5)">${markArt(false, 'poster', 16)}</g>`;
  return svg('Stemma', 55.5, 20, '0 0 55.5 20', symbol + lettering('poster', 19.5, 13.26, 8.96, small));
}

function wordmark(proof) {
  return svg('Stemma', 247, 54, '0 0 247 54', lettering(proof, 0, 50, 64, display));
}

function image(source) {
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(source);
}

function save(src, name) {
  const a = document.createElement('a');
  a.href = src;
  a.download = 'stemma-' + name + '.svg';
  a.click();
}

export function mountIdentity() {
  const root = document.querySelector('#identity');
  const select = root.querySelector('#identity-proof');
  const art = root.querySelector('.identity-art');
  const names = ['logo', 'mark', 'icon', 'wordmark'];
  const images = art.querySelectorAll('img');
  const refresh = () => {
    const proof = select.value;
    art.dataset.proof = proof;
    const sources = [logo(proof), mark(false, proof), mark(true, proof), wordmark(proof)];
    images.forEach((img, i) => { img.src = image(sources[i]); });
  };
  root.querySelectorAll('.identity-files button').forEach((button, i) => {
    button.onclick = () => save(images[i].src, names[i] + '-' + select.value);
  });
  select.onchange = refresh;
  refresh();

  const sizes = root.querySelector('.identity-sizes');
  for (const size of [16, 24, 32]) {
    const group = document.createElement('div');
    group.textContent = size + ' px';
    for (const icon of [false, true]) {
      const img = new Image(size, size);
      img.alt = '';
      img.src = image(mark(icon, 'poster', size));
      const button = document.createElement('button');
      const kind = icon ? 'icon' : 'mark';
      button.setAttribute('aria-label', 'Download ' + size + ' px ' + kind + ' SVG');
      button.onclick = () => save(img.src, kind + '-' + size);
      button.append(img);
      group.append(button);
    }
    sizes.append(group);
  }
  const compact = root.querySelector('.compact-logo');
  compact.querySelector('img').src = image(smallLogo());
  compact.onclick = () => save(compact.querySelector('img').src, 'logo-16');

  // The header sits on the interface ground and follows the guide theme independently of the proof.
  document.querySelector('.mast .name').innerHTML = logo('poster')
    .replaceAll(ink, 'currentColor').replaceAll(paper, 'var(--ground-face)');
  document.querySelector('link[rel=icon]').href = image(mark(true, 'poster', 16));
}
