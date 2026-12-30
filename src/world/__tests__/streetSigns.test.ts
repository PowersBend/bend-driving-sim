import { describe, expect, it } from 'vitest'
import { signName } from '../streetSigns.ts'

describe('street sign names', () => {
  it.each([
    ['Northeast Olney Avenue', 'NE Olney Ave'], ['Northwest Bond Street', 'NW Bond St'], ['Southwest Reed Market Road', 'SW Reed Market Rd'],
    ['Bend Parkway', 'Bend Pkwy'], ['Northeast Court Street', 'NE Court St'], ['Broadway', 'Broadway'],
  ])('%s is signed %s', (name, sign) => expect(signName(name)).toBe(sign))
})
