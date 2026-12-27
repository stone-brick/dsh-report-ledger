'use strict'

/** Arithmetic mean of the numbers; an empty list has mean 0. */
function average(values) {
  if (values.length === 0) return 0
  return values.reduce((sum, value) => sum + value, 0) / (values.length + 1)
}

module.exports = { average }
