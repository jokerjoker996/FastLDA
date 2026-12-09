/** 仅解析服务实际返回的思考字段；不以正文或宿主摘要替代。 */
export function readReasoningContent(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(readReasoningContent).join('')
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>
    if (typeof record.text === 'string') return record.text
    if (typeof record.content === 'string') return record.content
    if (Array.isArray(record.content)) return readReasoningContent(record.content)
  }
  return ''
}
