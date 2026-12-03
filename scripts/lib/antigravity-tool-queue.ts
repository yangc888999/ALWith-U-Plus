export function toolPermissionChoice(options: ReadonlyArray<{ kind: string; optionId: string }>): string | null {
  return (
    (options.find((option) => option.kind === "allow_once") ?? options.find((option) => option.kind === "allow_always"))
      ?.optionId ?? null
  )
}

export class AntigravityToolQueue<Turn, Call extends { callId: string; turn: Turn }> {
  private pending = new Map<string, Call>()
  private queued: Call[] = []
  private publish: (call: Call) => void
  private cancel: (call: Call) => void

  constructor(publish: (call: Call) => void, cancel: (call: Call) => void) {
    this.publish = publish
    this.cancel = cancel
  }

  has(callId: string): boolean {
    return this.pending.has(callId)
  }

  enqueue(call: Call): void {
    this.queued.push(call)
    this.pump()
  }

  take(callId: string): Call | undefined {
    const call = this.pending.get(callId)
    if (call !== undefined) this.pending.delete(callId)
    return call
  }

  pump(): void {
    const waiting = this.queued
    this.queued = []
    for (const call of waiting) {
      if ([...this.pending.values()].some((pending) => pending.turn === call.turn)) {
        this.queued.push(call)
        continue
      }
      this.pending.set(call.callId, call)
      this.publish(call)
    }
  }

  release(turn: Turn): void {
    const cancelled = [...this.pending.values(), ...this.queued].filter((call) => call.turn === turn)
    this.queued = this.queued.filter((call) => call.turn !== turn)
    for (const call of cancelled) {
      this.pending.delete(call.callId)
      this.cancel(call)
    }
    this.pump()
  }
}
