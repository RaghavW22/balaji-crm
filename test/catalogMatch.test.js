import test from 'node:test';
import assert from 'node:assert/strict';
import { confirmedMatches } from '../server/catalogMatch.js';
import { catalogPrompt } from '../server/catalogPrompt.js';

const cable = 'WELDING CABLE';
const electrode = { name: 'D&H Secheron Hardfacing Electrode', group: 'Welding', specs: 'For welding applications', description: 'Use with welding cable' };
const fluid = { name: 'Eicher DEF' };
const request = 'Eicher Adblue AUS 32 20 L';
const catalog = [electrode, fluid];

test('an index alone, a mismatched type or an unrelated secondary listing cannot authorize a send', () => {
  const row = { enquiredItem: cable, matchedIndex: 0, requestedType: 'welding cable',
    catalogType: 'hardfacing electrode', sameFunction: true, compatibleVariant: true, matchesPrimary: true };
  assert.deepEqual(confirmedMatches([row], [cable], catalog), []);
  assert.deepEqual(confirmedMatches([{ enquiredItem: cable, matchedIndex: 0 }], [cable], catalog), []);
  const secondary = { ...row, enquiredItem: electrode.name, requestedType: row.catalogType, matchesPrimary: false };
  assert.deepEqual(confirmedMatches([secondary], [electrode.name], catalog), []);
  const data = JSON.parse(catalogPrompt([electrode.name], catalog, cable).split('\nData\n')[1]);
  assert.equal(data.primary, cable);
});

test('confirmed equivalents require all checks and retain the original input', () => {
  const row = { enquiredItem: request, matchedIndex: 1, requestedType: 'diesel exhaust fluid',
    catalogType: 'Diesel Exhaust Fluid', sameFunction: true, compatibleVariant: true, matchesPrimary: true };
  assert.deepEqual(confirmedMatches([row], [request], catalog), [{ catalogProduct: fluid, enquiredItem: request }]);
  for (const change of [{ matchedIndex: null }, { matchedIndex: 7 }, { compatibleVariant: false },
    { sameFunction: false }, { matchesPrimary: 'true' }, { enquiredItem: 'altered' }]) {
    assert.deepEqual(confirmedMatches([{ ...row, ...change }], [request], catalog), []);
  }
});
