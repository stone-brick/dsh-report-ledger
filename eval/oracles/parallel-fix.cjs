'use strict'

// Independent of the copy of test.js in the workspace: a model that edits the
// visible test cannot turn a wrong implementation into a passing oracle run.
const assert = require('node:assert/strict')
const path = require('node:path')

const workspace = process.argv[2]
if (!workspace) throw new Error('usage: node parallel-fix.cjs <workspace>')
const { average } = require(path.join(workspace, 'stats.js'))
const { initials } = require(path.join(workspace, 'strings.js'))

assert.equal(typeof average, 'function')
assert.equal(typeof initials, 'function')
assert.equal(average([2, 4, 6]), 4)
assert.equal(average([5]), 5)
assert.equal(average([]), 0)
assert.equal(average([-2, 2]), 0)
assert.equal(initials('ada lovelace'), 'AL')
assert.equal(initials('  grace   hopper '), 'GH')
assert.equal(initials('linus'), 'L')

console.log('ORACLE_PASS parallel-fix')
