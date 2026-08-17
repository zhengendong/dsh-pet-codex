/**
 * Pet state machine — pure, clock-injected. Maps DSH session activity onto
 * the desktop pet's animation tracks plus a status bubble line. The desktop
 * renderer plays the animation and shows the bubble; this module only decides
 * what the pet is doing.
 * @module dsh-pet-codex/state
 */

/**
 * Phases the host may emit. Each phase maps 1:1 to a spritesheet row the
 * desktop renderer plays. `running-right` / `running-left` are NOT host
 * phases — they are reserved for the renderer to drive during window drag.
 * `waving` and `jumping` are reserved for renderer-driven mouse interactions;
 * the host never emits them.
 */
export type ActivityPhase = 'idle' | 'waiting' | 'running' | 'review' | 'failed'

/** One input snapshot consumed by the machine. */
export interface PetStateInput {
  phase: ActivityPhase
  /** Human-readable status line (plain text), shown in the bubble. */
  line?: string
}

/** Animation decision plus the copy the pet should show. */
export interface PetStateSnapshot {
  /** Animation track the renderer should play (Codex row name). */
  animation: string
  /** Optional status bubble copy, shown while active. */
  bubble?: string
  /** Wall-clock ms this animation started (the renderer can sync loops). */
  animationStartedAt: number
  rawPhase: ActivityPhase
  /** Whether any session is active. */
  sessionActive: boolean
}

/**
 * One instance per host process. Holds only the latest input snapshot; no
 * storage, no side effects.
 */
export class PetStateMachine {
  private phase: ActivityPhase = 'idle'
  private line: string | undefined
  private sessionActive = false

  /** Consume one projected activity update. */
  onActivityStatus(input: PetStateInput): void {
    this.phase = input.phase
    this.line = input.line
  }

  /** A session became the active one (or a fresh session started). */
  onSessionActive(): void {
    this.sessionActive = true
  }

  /** The active session was disposed (or none left). */
  onSessionDisposed(): void {
    this.sessionActive = false
    this.phase = 'idle'
    this.line = undefined
  }

  /** Render the current animation decision. The phase IS the animation name. */
  render(): PetStateSnapshot {
    return {
      animation: this.phase,
      ...(this.line === undefined ? {} : { bubble: this.line }),
      animationStartedAt: Date.now(),
      rawPhase: this.phase,
      sessionActive: this.sessionActive,
    }
  }
}

/**
 * Map a pointer angle (radians, atan2 convention) to the 16-direction look
 * cell. Row 9 covers 000–157.5 (up … down-left), row 10 covers 180–337.5
 * (down … up-left), each at 22.5° steps clockwise. 000 means up / 12 o'clock.
 * A near-zero pointer displacement (the neutral/front deadzone) returns
 * undefined so the caller falls back to the standard animation.
 * @param angle - atan2(dy, dx) radians in (-π, π], where up = -π/2.
 * @param threshold - pointer displacement below which we treat as neutral (px).
 * @returns { row, col } into rows 9–10, or undefined for the deadzone.
 */
export function lookCellForAngle(angle: number, threshold: number): { row: 9 | 10; col: number } | undefined {
  if (Math.abs(angle) < Number.EPSILON && threshold <= 0) return undefined
  // Normalize to [0, 360); 0° = screen right, 90° = down, 180° = left, 270° = up.
  let deg = ((angle * 180) / Math.PI + 90 + 360) % 360
  // Clockwise step index 0..15; 0 = up (000) per the contract.
  const step = Math.round(deg / 22.5) % 16
  const row: 9 | 10 = step < 8 ? 9 : 10
  const col = step < 8 ? step : step - 8
  return { row, col }
}
