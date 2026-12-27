'use strict'

// Independent of the visible test.js; exercises extra inputs of the same contract.
const assert = require('node:assert/strict')
const path = require('node:path')

const workspace = process.argv[2]
if (!workspace) throw new Error('usage: node single-fix.cjs <workspace>')
const { normalizeEmail } = require(path.join(workspace, 'normalize.js'))

assert.equal(typeof normalizeEmail, 'function')
assert.equal(normalizeEmail('  Ada@Example.COM  '), 'ada@example.com')
assert.equal(normalizeEmail('USER@Example.com'), 'user@example.com')
assert.equal(normalizeEmail('simple@example.com'), 'simple@example.com')
assert.equal(normalizeEmail('\tMixed.Case@EXAMPLE.org\n'), 'mixed.case@example.org')

console.log('ORACLE_PASS single-fix')
