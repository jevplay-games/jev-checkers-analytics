import test from 'node:test';
import assert from 'node:assert/strict';
import { balancedScore, compareBalanced } from '../server/leaderboards.js';

test('balanced score weights each color equally', () => {
  assert.equal(balancedScore(20, 10, 0, 100), 50);
  assert.equal(balancedScore(20, 10, 20, 10), 100);
  assert.equal(balancedScore(10, 10, 10, 10), 50);
  assert.equal(balancedScore(0, 0, 0, 10), null);
});

test('leaderboard sorts by qualification, balanced score, games, wins and ID', () => {
  const balanced = {
    redGames: 10, whiteGames: 10, redUnits: 10, whiteUnits: 10, games: 20, wins: 5,
  };
  const entries = [
    {...balanced, id: 'same-balance-z'},
    {...balanced, id: 'z-more-games', whiteGames: 20, whiteUnits: 20, games: 30},
    {...balanced, id: 'z-more-wins', wins: 6},
    {id: 'one-color-provisional', redGames: 19, whiteGames: 1, redUnits: 38, whiteUnits: 2, games: 20, wins: 20},
    {...balanced, id: 'same-balance-a'},
    {...balanced, id: 'higher-balance', redUnits: 11, wins: 4},
  ];
  assert.deepEqual(entries.sort(compareBalanced).map(entry => entry.id), [
    'higher-balance', 'z-more-games', 'z-more-wins', 'same-balance-a', 'same-balance-z', 'one-color-provisional',
  ]);
});
