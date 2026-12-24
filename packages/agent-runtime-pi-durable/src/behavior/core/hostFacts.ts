import type { JsonValue, ThreadId } from '@cherrystudio/agent-runtime'

import type { CallKey, GoalBudget } from './facts'

export type CallRef = { readonly thread: ThreadId; readonly key: CallKey }
export type ApprovalAnswer =
  | { readonly kind: 'granted'; readonly args?: JsonValue }
  | { readonly kind: 'denied'; readonly feedback?: string }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'recheck' }
export type QuestionOption = { readonly label: string; readonly description: string; readonly preview?: string }
export type QuestionItem = {
  readonly question: string
  readonly header: string
  readonly options: readonly QuestionOption[]
  readonly multiSelect: boolean
}
export type QuestionAnswer =
  | {
      readonly status: 'answered'
      readonly answers: { readonly [question: string]: string }
      readonly annotations?: { readonly [question: string]: { readonly notes?: string } }
    }
  | { readonly status: 'declined'; readonly feedback?: string }
  | { readonly status: 'unavailable' }
/** The per-subagent overrides a model accepts. */
export type ModelParameterSupport = {
  /** Values `reasoning_effort` may take; empty when the model has no adjustable reasoning. */
  readonly reasoningEfforts: readonly string[]
  /** Absent when the model takes no temperature. */
  readonly temperature?: {
    readonly min: number
    readonly max: number
    /** The model ignores a temperature while it reasons. */
    readonly needsReasoningOff: boolean
  }
}
export type SubagentModelCandidate = {
  readonly key: string
  readonly provider: string
  readonly model: string
  readonly exact: boolean
  /** Absent: the model accepts no override. */
  readonly support?: ModelParameterSupport
}
export type ModelFacts = {
  readonly candidates: readonly SubagentModelCandidate[]
  /** The model key of the conversation the call runs in; the host snapshot supplies it, never empty. */
  readonly parentModelKey: string
  /** The model key a child gets when none is named; the host snapshot supplies it, never empty. */
  readonly defaultChildModelKey: string
  /** The overrides the parent and default child models accept, by model key; a missing model accepts none. */
  readonly support?: { readonly [modelKey: string]: ModelParameterSupport }
  /** Whether the conversation's model can call tools; a goal needs it. */
  readonly supportsTools: boolean
}
export type VerifierVerdict = { readonly verdict: 'met' | 'not_met' | 'impossible'; readonly reason: string }
export type GoalDefaults = {
  readonly maxGoalRounds: number
  readonly maxGoalRoundsCeiling: number
  readonly budget?: GoalBudget
  readonly blockedAfter: number
}
export type Autonomy = 'auto' | 'confirm-each-round'
export type PermissionMode = 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan' | 'auto'

/** Full settings for the scripted host. Decisions take only the fields they consume. */
export interface HostSettingsSnapshot {
  readonly goalDefaults: GoalDefaults
  readonly autonomy: Autonomy
  readonly permissionMode: PermissionMode
  readonly maxBackground: number
  readonly offloadThreshold: number
}
/** Per-call inputs gathered from host ports before `Ledger.transact`. */
export interface CallInputs {
  readonly now: number
  readonly settings: Omit<HostSettingsSnapshot, 'offloadThreshold'>
  readonly models?: ModelFacts
  readonly verdict?: VerifierVerdict
  readonly args?: JsonValue
}
