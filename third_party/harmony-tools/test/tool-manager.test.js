const test = require('node:test');
const assert = require('node:assert/strict');
const {
  harmonybrewGitPath,
  harmonybrewBinaryPath,
  verifyGitVersion,
} = require('../tool-manager');

test('Harmonybrew paths follow the currentUser layout', () => {
  assert.equal(
    harmonybrewBinaryPath('brew'),
    '/storage/Users/currentUser/.harmonybrew/bin/brew',
  );
  assert.equal(
    harmonybrewGitPath(),
    '/storage/Users/currentUser/.harmonybrew/bin/git',
  );
});

test('verifyGitVersion executes Git and returns its version', async () => {
  const output = await verifyGitVersion('/usr/bin/git');
  assert.match(output, /^git version \d+\.\d+/);
});

test('verifyGitVersion rejects a non-Git executable', async () => {
  await assert.rejects(
    verifyGitVersion('/bin/false'),
    /Unable to use Git executable/,
  );
});
