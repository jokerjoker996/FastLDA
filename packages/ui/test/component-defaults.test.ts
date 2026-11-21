import { describe, expect, it } from 'vitest'
import { createCommand } from '../src/commands/builders'
import { sketchSectionsFromParams } from '../src/wing/sketch'

describe('独立添加部件的默认参数', () => {
  it('独立机身有可缩放的长宽高', () => {
    const command = createCommand({ parentId: null, type: 'body' })
    expect(command.payload.params).toMatchObject({ shape: 'ellipsoid', length: 600, width: 120, height: 100 })
  })

  it('独立旋翼默认显示桨叶，独立翼面有完整模板尺寸', () => {
    expect(createCommand({ parentId: null, type: 'rot' }).payload.params).toMatchObject({ diameter: 320, display: 'blades' })
    expect(createCommand({ parentId: null, type: 'wing' }).payload.params).toMatchObject({ wingMode: 'template', span: 1000, rootChord: 300 })
  })

  it('空参数或缺少截面的旧翼面也能打开默认草图', () => {
    const empty = sketchSectionsFromParams({})
    expect(empty).toHaveLength(2)
    expect(empty[0]?.chord).toBe(300)
    expect(empty[1]?.stationSpan).toBe(1000)
  })
})
