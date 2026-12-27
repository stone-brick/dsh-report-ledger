'use strict'

const assert = require('node:assert/strict')
const { normalizeEmail } = require('./normalize')

assert.equal(normalizeEmail('  Ada@Example.COM  '), 'ada@example.com')
assert.equal(normalizeEmail('USER@Example.com'), 'user@example.com')
assert.equal(normalizeEmail('simple@example.com'), 'simple@example.com')

console.log('PASS single-fix')
