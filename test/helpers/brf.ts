import { MOTORCYCLE_PROFILE_TEXT } from '../../src/routing/brouter/profileText'

const tokens = MOTORCYCLE_PROFILE_TEXT.replace(/#.*/g, '').replace(/[()]/g, ' ').split(/\s+/).filter(Boolean)

/**
 * Evaluates one variable of the profile's way context the way BRouter does, so
 * tests can compare what roads cost without a routing server. Covers only the
 * operators motorcycle.brf uses.
 */
export function wayCost(
  params: Record<string, string>,
  tags: Record<string, string>,
  variable = 'costfactor',
): number {
  const vars: Record<string, number> = {}
  let context = ''
  let i = 0

  const expect = (word: string) => {
    if (tokens[i++] !== word) throw new Error(`Profile: expected "${word}" near "${tokens.slice(i - 5, i).join(' ')}"`)
  }
  const binary: Record<string, (a: number, b: number) => number> = {
    add: (a, b) => a + b, sub: (a, b) => a - b, multiply: (a, b) => a * b, divide: (a, b) => a / b,
    max: Math.max, min: Math.min, equal: (a, b) => +(a === b), greater: (a, b) => +(a > b),
    or: (a, b) => +(!!a || !!b), and: (a, b) => +(!!a && !!b),
  }
  const expression = (): number => {
    const token = tokens[i++]!
    const op = binary[token]
    if (op) return op(expression(), expression())
    if (token === 'not') return +!expression()
    if (token === 'switch' || token === 'if') {
      const condition = expression()
      if (token === 'if') expect('then')
      const yes = expression()
      if (token === 'if') expect('else')
      const no = expression()
      return condition ? yes : no
    }
    if (token === 'true' || token === 'false') return +(token === 'true')
    if (/^-?[\d.]+$/.test(token)) return Number(token)
    const eq = token.indexOf('=')
    if (eq > 0) {
      const actual = tags[token.slice(0, eq)] ?? ''
      const wanted = token.slice(eq + 1)
      return +(wanted === '' ? actual === '' : wanted.split('|').includes(actual))
    }
    if (!(token in vars)) throw new Error(`Profile: unknown name "${token}"`)
    return vars[token]!
  }

  while (i < tokens.length) {
    if (tokens[i]!.startsWith('---context:')) {
      context = tokens[i++]!.slice(11)
      if (context === 'node') break
      continue
    }
    expect('assign')
    const name = tokens[i++]!
    if (tokens[i] === '=') i++
    const value = expression()
    vars[name] = context === 'global' && name in params ? Number(params[name]) : value
  }
  return vars[variable]!
}
