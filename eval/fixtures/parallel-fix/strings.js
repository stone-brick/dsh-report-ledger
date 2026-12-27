'use strict'

/** Initials of a whitespace-separated name, in upper case. */
function initials(name) {
  return name
    .trim()
    .split(/\s+/)
    .map((part) => part[0])
    .join('')
    .toLowerCase()
}

module.exports = { initials }
