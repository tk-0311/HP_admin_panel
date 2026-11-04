import assert from 'node:assert/strict';
import { test } from 'node:test';
import { draftOptions } from '../lib/caption-drafts';

test('draft editing preserves option order and trims three- and nine-option sets', () => {
  for (const count of [3,9]) {
    const options = Array.from({ length: count }, (_, index) => `  Draft option ${index + 1}  `);
    assert.deepEqual(draftOptions(options, count === 9 ? 'mixed' : 'dry').captions, options.map(option => option.trim()));
  }
});
test('draft options reject missing, malformed, blank, duplicate, and oversized values', () => {
  const nine = Array.from({ length: 9 }, (_, index) => `Option ${index}`);
  for (const value of [null, {}, [], ['One','Two'], [...nine,'Ten'], ['One',null,'Three'], [['One'],'Two','Three'], ['One','  ','Three'], ['Same','same','Third'], ['x'.repeat(281),'Two','Three']]) assert.throws(() => draftOptions(value, 'dry'));
  assert.throws(() => draftOptions([...nine.slice(0,8),' option 0 '], 'mixed'), /distinct/);
});
test('three-option drafts use one style while nine-option drafts use all styles', () => {
  const three = ['One','Two','Three'], nine = Array.from({ length: 9 }, (_, index) => `Option ${index}`);
  for (const style of ['dry','wholesome','absurd']) assert.equal(draftOptions(three, style).style, style);
  for (const style of [null, 'mixed', '', 'other']) assert.throws(() => draftOptions(three, style));
  for (const style of ['dry','wholesome','absurd']) assert.throws(() => draftOptions(nine, style));
});
test('draft character limits count Unicode characters consistently with Postgres', () => {
  assert.equal(Array.from(draftOptions(['😃'.repeat(280),'Two','Three'], 'dry').captions[0]).length, 280);
  assert.throws(() => draftOptions(['😃'.repeat(281),'Two','Three'], 'dry'));
});
