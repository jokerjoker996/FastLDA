import { describe, expect, it } from 'vitest'
import { AERO_COLORBAR_BACKGROUND, AERO_COLOR_STOPS, aeroColorRgb } from '../src/components/aeroColors'

describe('XFLR5 风格气动连续色谱', () => {
  it('端点截断且零值使用绿色而不是白色', () => {
    expect(aeroColorRgb(-100, -1, 1)).toEqual([...AERO_COLOR_STOPS[0].color])
    expect(aeroColorRgb(100, -1, 1)).toEqual([...AERO_COLOR_STOPS[AERO_COLOR_STOPS.length - 1].color])
    expect(aeroColorRgb(0, -1, 1)).toEqual([80, 200, 70])
  })

  it('整个色标均为有限 RGB，并与图例共用同一组色站', () => {
    for (let index = 0; index <= 100; index += 1) {
      const color = aeroColorRgb(index / 50 - 1, -1, 1)
      expect(color.every(channel => Number.isFinite(channel) && channel >= 0 && channel <= 255)).toBe(true)
    }
    expect(AERO_COLORBAR_BACKGROUND).toContain('rgb(0,190,150) 42%')
    expect(AERO_COLORBAR_BACKGROUND).toContain('rgb(255,220,20) 72%')
  })
})
