// Author ledger. Expand once per new version and compare with committed observations.jsonl.
// Part a touches the midpoint from above, b from below. x crosses it by one unit. A dot is null.
// B ball terminal, I inward, O outward, C parent curl, L line-fill, V observed inline.
// - absent, ? unknown, / inapplicable, ~ pending, ! disputed, # rejected, : stated only.
// > appends a later review of that claim or identity. A dash for the digit is unidentified.
import { fixtureContext } from './fixture.mjs';

const ledger = `
A 2 aB aI bB
B 2 aB bI
C 2 aB aI
D 2 aB aI
E 2 aB aI
F 3 bB bO
G 5 bB bI
H 3 aB aI
I 5 aB aI
J 3 aB a-C
K 3 aB a-C aI
L 3 aB a-I
M 3 aB a?I
N 3 aB a/I
O 4 aB
P 4 aB
Q 4 xB
R 4 xB
S 4 bB
T 4 bB
U 4 aB bB
V 4 .B .I
W 4 .B aI
X 4 aB bI
Y 4 aB aI
Z 4 bB bI
p01 2 .V
p02 2 aV>!V
p03 2 b~V
p04 2 b#V
p05 2 a:V
p06 2 b?V>V
p07 2>!2 aB aI
p08 ~2 aB aI
p09 - aB aI
p10 2 aB>~B aI>!I
p11 9 bB bO
p12 6 aB aI
p13 9 bB b-O
p14 9 bB a-O
p15 9 bB b-O bI
p16 9 bB b-O>!O
p17 6 aB a-C
p18 6 aB a-C a~I
p19 6 aB a-I
p20 6 aB a-C a!O
p21 7 bB bI
p22 7 aB bI
p23 7 .B .I
p24 7 aB aC
p25 8 bI
p26 8 .L bC
p27 7 .L
p28 6 .L
p29 8 .L xO
p30 7 .L aB aO
p31 6 .L bB bI
p32 8 .L bO
p33 7 .L aI aB
p34 6 .L aB aI
p35 8 .L aC
p36 7 .L aB bI
p37 6 .L aB aI
p38 6 aB a-C a#I
`;
const terms = { B: 'ball-terminal', I: 'inward-curl', O: 'outward-curl', C: 'terminal-curl', L: 'line-fill', V: 'observed-inline' };

function history(id, partId, digest, codes, identity = false) {
  return codes.split('>').map((code, i) => {
    const flag = code[0];
    const status = ({ '~': 'pending', '#': 'rejected' })[flag] ?? 'accepted';
    const state = ({ '-': 'absent', '?': 'unknown', '/': 'inapplicable' })[flag] ?? 'present';
    return { revision: i + 1, basis: flag === ':' ? 'stated' : 'judged', producer: 'synthetic', method: 'inspection', methodVersion: '1',
      evidence: { occurrenceId: id, partId, digest },
      review: { status, disputed: flag === '!', by: 'fixture', at: '2026-12-22T00:00:0' + i + 'Z', reason: 'synthetic test' },
      ...(identity ? { character: code === '-' ? null : code.at(-1) } : { state }) };
  });
}

export function observations() {
  const { pins } = fixtureContext();
  return ledger.trim().split('\n').map(line => {
    const [id, digit, ...traits] = line.split(' ');
    const { sourceId, release, instance, locator } = pins.get(id);
    const digest = locator.recordDigest ?? locator.fileDigest;
    const claims = traits.map(token => {
      const partId = token[0] === '.' ? null : token[0];
      return { concept: 'specimen:' + terms[token.at(-1)], partId, history: history(id, partId, digest, token.slice(1)) };
    });
    const parts = [...new Set(claims.map(c => c.partId).filter(Boolean))].map(id => {
      const [left, low, right, high] = { a: [5, 50, 25, 90], b: [50, 10, 70, 50], x: [5, 49, 25, 90] }[id];
      return { id, box: locator.kind === 'image' ? [left, 100 - high, right, 100 - low] : [left, low, right, high] };
    });
    return { schema: 'glyph-observation/1', id, sourceId, release, instance, locator,
      parts, identity: history(id, null, digest, digit, true), claims };
  });
}
