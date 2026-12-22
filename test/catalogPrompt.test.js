import test from 'node:test';
import assert from 'node:assert/strict';
import { catalogPrompt } from '../server/catalogPrompt.js';

test('Gemini receives only matching fields and retains grade, model and size', () => {
  const enquiries = ['Electrode E-7018, 3.15 mm - ₹ 500 / kg', 'AdBlue'];
  const product = {
    name: 'Welding electrode', group: 'Welding', specs: 'E-7018 3.15 mm', unit: 'kg',
    id: 'internal', imageUrl: 'https://example.org/image', price: '900'
  };
  const prompt = catalogPrompt(enquiries, [product, { name: 'DEF' }]);
  const data = JSON.parse(prompt.split('\nData\n')[1]);
  assert.deepEqual(data.enquiries, enquiries);
  assert.deepEqual(data.catalog, [
    { index: 0, name: product.name, group: product.group, specs: product.specs, unit: 'kg' },
    { index: 1, name: 'DEF' }
  ]);
});

test('catalog specifications are bounded for large catalogs', () => {
  const prompt = catalogPrompt(['DEF'], [{ name: 'DEF', specs: 'x'.repeat(10000) }]);
  assert.equal(JSON.parse(prompt.split('\nData\n')[1]).catalog[0].specs.length, 320);
});
