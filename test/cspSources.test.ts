import { describe, it, expect } from 'vitest'
import { headerStringFromObject } from '../src/utils/headers'

describe('[nuxt-security] CSP sources', () => {
  it('drops duplicates and a `none` next to other sources, as merged layer configs produce them', () => {
    expect(headerStringFromObject('contentSecurityPolicy', {
      'base-uri': ["'none'"],
      'img-src': ["'none'", "'self'", ' data: ', "'self'", 'data:'],
    })).toBe("base-uri 'none'; img-src 'self' data:;")
  })
})
