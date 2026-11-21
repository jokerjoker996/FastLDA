import { Component, type ErrorInfo, type ReactNode } from 'react'
import { COLORS, FONT, SPACE } from '../styles/tokens'

export class ToolErrorBoundary extends Component<{ children: ReactNode; label: string }, { failed: boolean; message: string }> {
  override state = { failed: false, message: '' }

  static getDerivedStateFromError(error: Error): { failed: boolean; message: string } {
    return { failed: true, message: error.message }
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // 错误限制在当前工具内，主界面和其他部件继续可用。
  }

  override render(): ReactNode {
    if (this.state.failed) {
      return <div style={{ padding: SPACE.md, color: COLORS.error, font: FONT.body }}>{this.props.label}：{this.state.message}</div>
    }
    return this.props.children
  }
}
