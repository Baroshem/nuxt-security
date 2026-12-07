import { describe, it, expect } from 'vitest'
import { injectNonceToTags } from '../src/utils/nonce'

describe('[nuxt-security] Nonce injection', () => {
  it.each([
    [
      'adds the nonce to script, style and link tags',
      '<link rel="stylesheet" href="/a.css"><style>a{}</style><script src="/a.js"></script>',
      '<link nonce="NONCE" rel="stylesheet" href="/a.css"><style nonce="NONCE">a{}</style><script nonce="NONCE" src="/a.js"></script>'
    ],
    [
      'handles tags without attributes',
      '<script>window.x = 1</script>',
      '<script nonce="NONCE">window.x = 1</script>'
    ],
    [
      'lowercases the tag name it rewrites',
      '<SCRIPT src="/a.js"></SCRIPT><Style>b{}</Style>',
      '<script nonce="NONCE" src="/a.js"></SCRIPT><style nonce="NONCE">b{}</Style>'
    ],
    [
      'leaves tag names inside an attribute value alone',
      '<a title="see <script> here" href="/x">x</a><script>1</script>',
      '<a title="see <script> here" href="/x">x</a><script nonce="NONCE">1</script>'
    ],
    [
      'honours escaped quotes inside an attribute value',
      '<div data-x="a \\" <style> b"></div><style>c{}</style>',
      '<div data-x="a \\" <style> b"></div><style nonce="NONCE">c{}</style>'
    ],
    [
      'ignores a `>` inside an attribute value',
      '<script data-x="a>b" src="/a.js"></script>',
      '<script nonce="NONCE" data-x="a>b" src="/a.js"></script>'
    ],
    [
      'copes with an unbalanced quote in text',
      'a " loose quote <script>1</script>',
      'a " loose quote <script nonce="NONCE">1</script>'
    ],
    [
      'leaves a tag that is never closed alone',
      'end of chunk <script src="/a.js"',
      'end of chunk <script src="/a.js"'
    ],
    [
      'does not touch elements whose name only starts with a tag name',
      '<links><scripts><styles>',
      '<links><scripts><styles>'
    ],
    [
      'returns markup without any of the tags unchanged',
      '<div class="a b"><p>text</p></div>',
      '<div class="a b"><p>text</p></div>'
    ],
    [
      'returns an empty string unchanged',
      '',
      ''
    ]
  ])('%s', (_name, html, expected) => {
    expect(injectNonceToTags(html, 'NONCE')).toBe(expected)
  })

  it('returns non-string elements as they are', () => {
    const element = { a: 1 }
    expect(injectNonceToTags(element, 'NONCE')).toBe(element)
    expect(injectNonceToTags(undefined, 'NONCE')).toBeUndefined()
  })

  it('handles a large page without exceeding the call stack', () => {
    const attributes = ' class="a b c" data-x="y"'.repeat(20)
    const html = `<div${attributes}><script>1</script></div>`.repeat(5000)
    const result = injectNonceToTags(html, 'NONCE') as string
    expect(result.match(/<script nonce="NONCE">/g)).toHaveLength(5000)
    expect(result).toHaveLength(html.length + 5000 * ' nonce="NONCE"'.length)
  })
})
