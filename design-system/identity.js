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

function mark(icon, proof, size = 640) {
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
  const art = tile + `<g transform="translate(${offset} ${offset}) scale(${scale})">${strokes}</g>`;
  return svg(icon ? 'Stemma icon' : 'Stemma Two peaks', size, size, '0 0 32 32', art);
}

function wordmark(proof) {
  const colour = proof === 'reverse' ? paper : ink;
  const m = 'M6 95.5V56C6 39 16 29 31 29C46 29 56 39 56 56V95.5M56 56C56 39 66 29 81 29C96 29 106 39 106 56V95.5';
  const letters = `<g transform="translate(-11.16 13.08) scale(2.76 3.12)">${stroke(spine, 2.86, colour)}</g>
    <g stroke="${colour}" fill="none" stroke-width="9" stroke-linecap="round" stroke-linejoin="round">
      <path transform="translate(79)" d="M14 12.5V74Q14 95.5 35 95.5H42"/>
      <path transform="translate(79)" d="M0 33H43"/>
      <path transform="translate(134)" stroke-linecap="butt" d="M66 82C60 93 51 97 37 97C18 97 5 83 5 63C5 43 18 29 37 29C56 29 68 43 68 61H6"/>
      <path transform="translate(220)" d="${m}"/>
      <path transform="translate(348)" d="${m}"/>
      <path transform="translate(473)" d="M68 63C68 42 55 29 37 29C18 29 5 44 5 63C5 82 18 97 37 97C55 97 68 84 68 63V95.5"/>
    </g>`;
  return svg('Stemma', 1132, 236, '-8 -8 566 118', letters);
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
  const names = ['mark', 'icon', 'wordmark'];
  const images = art.querySelectorAll('img');
  const refresh = () => {
    const proof = select.value;
    art.dataset.proof = proof;
    const sources = [mark(false, proof), mark(true, proof), wordmark(proof)];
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
  document.querySelector('.mast .name img').src = image(mark(true, 'poster', 24));
  document.querySelector('link[rel=icon]').href = image(mark(true, 'poster', 16));
}
