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

// Inter SemiBold 3.12 outlines, 2816 units per em. All artwork remains independent of installed fonts.
const outlines = {
  S: 'M1315 1485H1672C1665 1831 1370 2076 934 2076C504 2076 181 1834 182 1472C182 1178 391 1009 728 922L961 862C1182 806 1328 737 1329 578C1328 403 1162 286 920 286C688 286 508 390 493 605H128C143 198 446 -31 923 -31C1414 -31 1699 214 1700 575C1699 930 1406 1092 1098 1165L906 1213C738 1253 556 1324 558 1495C559 1649 697 1762 929 1762C1150 1762 1296 1659 1315 1485Z',
  t: 'M953 1536H650V1904H288V1536H70V1256H288V402C286 113 496 -29 768 -21C871 -18 942 2 981 15L920 298C900 293 859 284 814 284C723 284 650 316 650 462V1256H953Z',
  e: 'M866 -30C1224 -30 1470 145 1534 412L1196 450C1147 320 1027 252 871 252C637 252 482 406 479 669H1549V780C1549 1319 1225 1556 847 1556C407 1556 120 1233 120 759C120 277 403 -30 866 -30ZM480 913C491 1109 636 1274 852 1274C1060 1274 1200 1122 1202 913Z',
  m: 'M186 0H548V934C548 1123 674 1251 830 1251C983 1251 1088 1148 1088 990V0H1443V958C1443 1131 1546 1251 1721 1251C1867 1251 1983 1165 1983 975V0H2346V1031C2346 1374 2148 1556 1866 1556C1643 1556 1473 1446 1405 1275H1389C1330 1449 1181 1556 974 1556C768 1556 614 1450 550 1275H532V1536H186Z',
  a: 'M628 -31C869 -31 1013 82 1079 211H1091V0H1439V1028C1439 1434 1108 1556 815 1556C492 1556 244 1412 164 1132L502 1084C538 1189 640 1279 817 1279C985 1279 1077 1193 1077 1042V1036C1077 932 968 927 697 898C399 866 114 777 114 431C114 129 335 -31 628 -31ZM722 235C571 235 463 304 463 437C463 576 584 634 746 657C841 670 1031 694 1078 732V551C1078 380 940 235 722 235Z',
};

// Origins after kerning. Only the larger setting has the five pair adjustments.
const display = [0, 1766.048, 2758.096, 4336.984, 6766.424, 9224.024];
const small = [0, 1828, 2882, 4551, 7079, 9607];

function lettering(proof, x, y, size, origins) {
  const scale = size / 2816;
  const colour = proof === 'reverse' ? paper : ink;
  const paths = [...'Stemma'].map((letter, i) =>
    `<path transform="translate(${origins[i].toFixed(4)} 0)" d="${outlines[letter]}"/>`).join('');
  return `<g transform="translate(${x} ${y}) scale(${scale} ${-scale})" fill="${colour}">${paths}</g>`;
}

function logo(proof) {
  const symbol = `<g transform="scale(4)">${markArt(false, proof)}</g>`;
  return svg('Stemma', 380, 128, '0 0 380 128', symbol + lettering(proof, 133, 87.2, 64, display));
}

function smallLogo() {
  const symbol = `<g transform="translate(0 2) scale(.5)">${markArt(false, 'poster', 16)}</g>`;
  return svg('Stemma', 54.25, 20, '0 0 54.25 20', symbol + lettering('poster', 18.25, 13.26, 8.96, small));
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
