/**
 * Official session event projection — pure. Maps the durable DSH session
 * vocabulary onto the pet's visual phases. Holds no state of its own; callers
 * keep a {@link ProjectionRuntime} per session and feed events in arrival
 * order.
 * @module dsh-pet-codex/event-projection
 */

import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { PetStateInput } from './state.ts'

/** Per-session facts needed to project the official event stream. */
export interface ProjectionRuntime {
  activeTools: Set<string>
  officialEventsSeen: boolean
  stepHadFailure: boolean
}

/** One official event projection. */
export interface PetActivityTransition {
  input: PetStateInput
}

export function emptyProjectionRuntime(): ProjectionRuntime {
  return { activeTools: new Set(), officialEventsSeen: false, stepHadFailure: false }
}

/** Keep tool names readable inside the compact status bubble. */
function displayToolName(name: string): string {
  const compact = name.replace(/\s+/g, ' ').trim() || '工具'
  return compact.length <= 24 ? compact : `${compact.slice(0, 21)}...`
}

/** Whether a phase is one of the spritesheet tracks the host may emit. */
export function isActivityPhase(phase: string): phase is PetStateInput['phase'] {
  return ['idle', 'waiting', 'running', 'review', 'failed'].includes(phase)
}

/**
 * Project the durable DSH session vocabulary into the pet's visual phases.
 * Unknown and log-only events do not disturb the last meaningful activity.
 *
 * Phase names ARE spritesheet tracks:
 * - `running`: generic "model is doing something" track. Used for thinking,
 *   reviewing text output, and tool in flight. The bubble text distinguishes
 *   the specific activity.
 * - `review`: written-output inspection (between assistant message and the
 *   next step) — a brief check before moving on.
 * - `waiting`: needs the user to make a decision (approval blocked, etc.).
 * - `idle`: nothing happening.
 * - `failed`: tool error, turn error, max-tokens, interrupted.
 *
 * Note: `running-right` and `running-left` are NOT host phases. They are
 * reserved for the renderer to drive during window drag (mirrored walk),
 * and `waving` / `jumping` are reserved for mouse-interaction reactions in
 * the renderer.
 */
export function projectOfficialEvent(
  event: SessionEvent,
  runtime: ProjectionRuntime,
): PetActivityTransition | undefined {
  switch (event.type) {
    case 'turn/start':
      runtime.activeTools.clear()
      runtime.stepHadFailure = false
      return { input: { phase: 'running', line: '等待模型响应' } }
    case 'step/start':
      runtime.activeTools.clear()
      runtime.stepHadFailure = false
      return { input: { phase: 'running', line: '等待模型响应' } }
    case 'assistant/chunk': {
      const { chunk } = event.data
      if (chunk.type === 'reasoning-delta' && chunk.text.length > 0) {
        return { input: { phase: 'running', line: '正在思考' } }
      }
      if (chunk.type === 'text-delta' && chunk.text.length > 0) {
        return { input: { phase: 'running', line: '整理回复中' } }
      }
      return undefined
    }
    case 'assistant/message':
      // Assistant message emitted: brief inspection moment before the loop
      // continues. Use the review track; bubble is short-lived.
      return { input: { phase: 'review', line: '审视回复' } }
    case 'tool/call':
      runtime.activeTools.add(String(event.data.callId))
      return {
        input: {
          phase: 'running',
          line: `正在使用 ${displayToolName(event.data.name)}`,
        },
      }
    case 'tool/result': {
      const block = event.data.message.content[0]
      runtime.activeTools.delete(String(event.data.message.source.callId))
      runtime.stepHadFailure ||= event.data.error !== undefined || block?.isError === true
      if (runtime.activeTools.size > 0) {
        return {
          input: {
            phase: 'running',
            line: `还有 ${runtime.activeTools.size} 个工具运行中`,
          },
        }
      }
      return runtime.stepHadFailure
        ? { input: { phase: 'failed', line: '工具执行失败' } }
        : { input: { phase: 'running', line: '处理工具结果' } }
    }
    case 'turn/end': {
      runtime.activeTools.clear()
      switch (event.data.reason.kind) {
        case 'completed':
          // Turn done: settle to idle. The celebration track (`jumping`) is
          // reserved for mouse-interaction reactions, not status transitions.
          return { input: { phase: 'idle', line: '完成啦' } }
        case 'error':
          return { input: { phase: 'failed', line: '执行失败' } }
        case 'max-tokens':
          return { input: { phase: 'failed', line: '达到输出上限' } }
        case 'interrupted':
          return { input: { phase: 'failed', line: '执行意外中断' } }
        case 'blocked':
          return { input: { phase: 'waiting', line: '等待你继续' } }
        case 'aborted':
          return { input: { phase: 'idle', line: '已停止' } }
        default:
          // TurnEndReasonMap is merge-extensible; a newer ending must not
          // leave the pet showing stale in-progress work.
          return { input: { phase: 'idle' } }
      }
    }
    default:
      return undefined
  }
}
