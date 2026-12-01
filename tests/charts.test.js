import test from 'node:test';
import assert from 'node:assert/strict';
import { materialSeries, mobilitySeries, opponentName, sideName } from '../public/lib/analytics.js';

const points = [
  {redMobility: 7, whiteMobility: 7, redMaterial: 1200, whiteMaterial: 1200},
  {redMobility: 8, whiteMobility: 6, redMaterial: 1200, whiteMaterial: 1100},
  {redMobility: 5, whiteMobility: 9, redMaterial: 1000, whiteMaterial: 1175},
];

test('ranked chart values and labels follow the human side', () => {
  const sides = [
    ['red', 'Pink', 'Ink', [7, 8, 5], [7, 6, 9], [0, 100, -175]],
    ['white', 'Ink', 'Pink', [7, 6, 9], [7, 8, 5], [0, -100, 175]],
  ];
  for (const [side, human, jev, humanMobility, jevMobility, balance] of sides) {
    assert.equal(sideName(side), human);
    assert.deepEqual(mobilitySeries(points, side, 'jev'), [
      {name: `You (${human})`, values: humanMobility, opponent: false},
      {name: `Jev (${jev})`, values: jevMobility, opponent: true},
    ], side);
    assert.deepEqual(materialSeries(points, side, 'jev'), [
      {name: 'You − Jev', values: balance, opponent: false},
    ], side);
  }
});

test('practice charts keep the local opponent label and series role', () => {
  assert.equal(opponentName('local'), 'Local opponent');
  assert.deepEqual(mobilitySeries(points, 'red', 'local'), [
    {name: 'You (Pink)', values: [7, 8, 5], opponent: false},
    {name: 'Local opponent (Ink)', values: [7, 6, 9], opponent: true},
  ]);
  assert.deepEqual(materialSeries(points, 'red', 'local'), [
    {name: 'You − Local opponent', values: [0, 100, -175], opponent: false},
  ]);
});
