/**
 * Central logging outlet for app code (src/).
 * Forwards arguments unchanged to the matching console method, so existing
 * behaviour (and anything observing console output) is preserved. Route new
 * diagnostics through here instead of calling console.* directly so sinks,
 * prefixes or filtering can be changed in one place later.
 */
export const logger = {
  warn: (...args) => console.warn(...args),
  error: (...args) => console.error(...args),
  log: (...args) => console.log(...args)
}

export default logger
