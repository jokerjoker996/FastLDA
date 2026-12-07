/** 本地长期记忆的共享数据契约；不包含模型、密钥或外部服务。 */

export type MemoryKind = 'preference' | 'fact' | 'instruction' | 'episode'
export type MemoryOrigin = 'user' | 'model' | 'summary'
export type MemoryVerification = 'user-confirmed' | 'tool-verified' | 'unverified'
export type MemoryStatus = 'active' | 'archived'

export interface MemorySource {
  sessionId: string
  runId?: string
}

export interface MemoryRecord {
  schema: 'fastlda.agent-memory/v1'
  id: string
  kind: MemoryKind
  text: string
  tags: string[]
  origin: MemoryOrigin
  verification: MemoryVerification
  status: MemoryStatus
  importance: number
  confidence: number
  pinned: boolean
  source: MemorySource
  contentHash: string
  supersedes: string[]
  redacted: boolean
  createdAtMs: number
  updatedAtMs: number
  lastUsedAtMs: number
  useCount: number
  expiresAtMs: number | null
}

export interface RememberMemoryInput {
  kind: MemoryKind
  text: string
  tags?: string[]
  origin: MemoryOrigin
  verification: MemoryVerification
  source: MemorySource
  importance?: number
  confidence?: number
  pinned?: boolean
  expiresAtMs?: number | null
}

export interface MemorySettings {
  enabled: boolean
  includeEpisodes: boolean
  maxContextRecords: number
  maxContextChars: number
}

export interface MemoryRecall {
  records: MemoryRecord[]
  omittedCount: number
  text: string
}

export interface MemoryStats {
  active: number
  archived: number
  corrupted: number
}
