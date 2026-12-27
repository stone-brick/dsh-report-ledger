'use strict'

const assert = require('node:assert/strict')
const { average } = require('./stats')
const { initials } = require('./strings')

assert.equal(average([2, 4, 6]), 4)
assert.equal(average([5]), 5)
assert.equal(average([]), 0)
assert.equal(initials('ada lovelace'), 'AL')
assert.equal(initials('  grace   hopper '), 'GH')
assert.equal(initials('linus'), 'L')

console.log('PASS parallel-fix')
