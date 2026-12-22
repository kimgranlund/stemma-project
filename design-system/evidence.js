// A source checkout has no attached browser result. Only a matching snapshot can supply one.
const byId = id => document.getElementById(id);
const date = value => new Date(value).toLocaleString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short',
  year: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' UTC';

async function readRecord(sha) {
  if (!sha) return { state: 'unverified' };
  try {
    const response = await fetch('./review.json', { cache: 'no-store' });
    if (!response.ok) return { state: 'unverified' };
    const record = await response.json();
    if (record.sha !== sha || record.state === 'stale') return { state: 'stale' };
    if (record.state === 'checked' && Number.isFinite(Date.parse(record.checkedAt)) &&
        Date.parse(record.checkedAt) >= Date.parse(record.builtAt) &&
        ['Chromium', 'WebKit'].every(engine => /^\d+(\.\d+)+$/.test(record.browsers?.[engine]))) return record;
  } catch { /* A static copy without the review server cannot claim a check. */ }
  return { state: 'unverified' };
}

export async function mountEvidence() {
  const sha = document.querySelector('meta[name=stemma-review]')?.content;
  const record = await readRecord(sha);
  const checked = record.state === 'checked';
  const result = checked ? 'Two replays checked' : record.state === 'stale' ? 'Out of date' : 'Unverified';
  if (sha) {
    const link = document.createElement('a');
    link.href = 'https://github.com/kimgranlund/stemma-project/blob/' + sha + '/design-system/index.html';
    link.textContent = 'Revision ' + sha.slice(0, 7);
    byId('revision').replaceChildren(link);
  }
  byId('review-result').textContent = result;
  byId('review-stamp').textContent = (sha ? sha.slice(0, 7) : 'Local checkout') + ' · ' + result + ' · View evidence';
  if (checked) {
    byId('checked-at').textContent = 'Checked ' + date(record.checkedAt);
    byId('engines').textContent = 'Chromium ' + record.browsers.Chromium + '\nWebKit ' + record.browsers.WebKit;
    byId('review-scope').textContent = 'Both browsers reopened the moved point and changed glyph from copied links in fresh sessions.';
    byId('review-detail').textContent = 'The checks covered keyboard recovery and a 320 px viewport. The ring check emulated reduced motion, higher contrast and forced colours. Physical devices and assistive technology remain untested. Built ' + date(record.builtAt) + '.';
  } else {
    byId('review-detail').textContent = (record.state === 'stale'
      ? 'Files changed after verification. '
      : 'This page has no matching browser record. ') + 'Run node design-system/verify.mjs at the committed revision to check both examples.';
  }
  for (const label of document.querySelectorAll('#evidence [data-result]')) label.textContent = checked ? 'Replay checked' : result;
  const surfaces = document.querySelectorAll('#inventory-guide [data-surface]');
  const examples = document.querySelectorAll('#inventory-guide [data-surface] a').length;
  byId('surface-count').textContent = surfaces.length
    ? examples + ' of ' + surfaces.length + ' surfaces link to a specific example. The remaining ' + (surfaces.length - examples) + ' have no sample here.'
    : 'The inventory could not be loaded.';
  byId('review-filter').onchange = event => {
    const value = event.target.value;
    for (const row of document.querySelectorAll('#evidence article')) row.hidden = value !== 'all' && !row.dataset.scope.split(' ').includes(value);
  };
  byId('evidence').dataset.reviewState = record.state;
}
