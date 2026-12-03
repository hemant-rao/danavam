/**
 * Pause / resume for a running task.
 *
 * A provider call cannot be frozen in the middle: aborting it would throw
 * away the tokens already paid for. Danavam instead pauses at "safe points":
 *
 *   - before a model call,
 *   - after the model answers and before its tools run,
 *   - after the tools finish and before the next model call.
 *
 * At a safe point the whole request is held open. No provider call is made
 * while paused and the conversation is not sent again. Resume continues from
 * the same messages, so the work is not repeated and no extra tokens are
 * spent.
 *
 * Events (for the live progress stream):
 *   pausing  the pause request was accepted; the current step is finishing
 *   paused   the run is now waiting at a safe point
 *   resumed  the run continues from the same step
 *   cancelled the client went away or the run was stopped
 */

class ControlCancelled extends Error {
  constructor() {
    super('Run cancelled');
    this.name = 'ControlCancelled';
  }
}

class RunControl {
  constructor({ onEvent = null } = {}) {
    this.state = 'running';
    this.onEvent = typeof onEvent === 'function' ? onEvent : null;
    this._waiters = [];
    this._pauseAnnounced = false;
    this._createdAt = Date.now();
  }

  get paused() { return this.state === 'paused'; }
  get cancelled() { return this.state === 'cancelled'; }
  /** True while a checkpoint is actually holding the run. */
  get waiting() { return this.state === 'paused' && this._waiters.length > 0; }

  _emit(type) {
    if (!this.onEvent) return;
    try {
      this.onEvent({ type, state: this.state, at: Date.now() - this._createdAt });
    } catch { /* progress must never break the run */ }
  }

  _release() {
    const waiters = this._waiters.splice(0);
    for (const resolve of waiters) {
      try { resolve(); } catch { /* ignore */ }
    }
  }

  pause() {
    if (this.state !== 'running') return this.state;
    this.state = 'paused';
    this._pauseAnnounced = false;
    this._emit('pausing');
    return this.state;
  }

  resume() {
    if (this.state !== 'paused') return this.state;
    this.state = 'running';
    this._pauseAnnounced = false;
    this._release();
    this._emit('resumed');
    return this.state;
  }

  toggle() {
    return this.paused ? this.resume() : this.pause();
  }

  cancel() {
    if (this.state === 'cancelled') return this.state;
    this.state = 'cancelled';
    this._pauseAnnounced = false;
    this._release();
    this._emit('cancelled');
    return this.state;
  }

  /**
   * Wait here while paused. Resolves when the run may continue. Throws
   * ControlCancelled if the client goes away. The optional AbortSignal is
   * the request's own signal, so closing the terminal never leaves a waiter
   * behind.
   */
  async checkpoint(signal = null) {
    if (this.state === 'cancelled') throw new ControlCancelled();
    if (signal?.aborted) throw new ControlCancelled();
    if (this.state !== 'paused') return this.state;

    if (!this._pauseAnnounced) {
      this._pauseAnnounced = true;
      this._emit('paused');
    }

    await new Promise(resolve => {
      if (this.state !== 'paused' || signal?.aborted) return resolve();
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        const index = this._waiters.indexOf(finish);
        if (index !== -1) this._waiters.splice(index, 1);
        if (signal && typeof signal.removeEventListener === 'function') {
          signal.removeEventListener('abort', finish);
        }
        resolve();
      };
      this._waiters.push(finish);
      if (signal && typeof signal.addEventListener === 'function') {
        signal.addEventListener('abort', finish, { once: true });
      }
    });

    if (this.state === 'cancelled' || signal?.aborted) throw new ControlCancelled();
    return this.state;
  }
}

function createRunControl(options) {
  return new RunControl(options);
}

module.exports = { RunControl, ControlCancelled, createRunControl };
