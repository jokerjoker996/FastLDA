import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { withDefaultSaveDirectory } from '../../apps/desktop/src/main/io/save-path'

describe('保存对话框默认目录', () => {
  it('裸文件名进入文档目录，避免默认写到用户配置根目录', () => {
    expect(withDefaultSaveDirectory('设计.fastlda', 'D:\\Documents')).toBe(join('D:\\Documents', '设计.fastlda'))
  })

  it('不改动用户明确选择的绝对路径或相对子目录', () => {
    expect(withDefaultSaveDirectory('D:\\models\\a.fastlda', 'D:\\Documents')).toBe('D:\\models\\a.fastlda')
    expect(withDefaultSaveDirectory('models/a.fastlda', 'D:\\Documents')).toBe('models/a.fastlda')
  })
})
