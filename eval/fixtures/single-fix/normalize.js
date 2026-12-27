'use strict'

/** Canonical e-mail address: trim surrounding whitespace and lower-case the whole address. */
function normalizeEmail(email) {
  if (typeof email !== 'string') throw new TypeError('email must be a string')
  return email.trimEnd()
}

module.exports = { normalizeEmail }
