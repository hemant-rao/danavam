/**
 * Pause / resume must hold a run at a safe point and continue it once, with
 * no repeated step. Run with: node --test test/run-control.test.js
 */

const { describe, it } = require('node:test');
const assert = require('node:assert');

const { createRunControl, ControlCancelled } = require('../lib/run-control');

const tick = () => new Promise(resolve => setImmediate(resolve));

describe('run control (pause / resume)', () => {
  it('holds at a checkpoint while paused and runs the next step exactly once', async () => {
    const events = [];
    const control = createRunControl({ onEvent: event => events.push(event.type) });
    let ran = 0;
    let release;
    const gate = new Promise(resolve => { release = resolve; });

    const run = (async () => {
      await gate;                // a model call in flight
      ran += 1;                 // the paid model call finishes
      await control.checkpoint(); // safe point before tools
      ran += 1;                 // a tool step
      await control.checkpoint(); // safe point before the next model call
      ran += 1;                 // the next model call
    })();

    control.pause();
    release();
    await tick();
    assert.strictEqual(ran, 1, 'the in-flight step finishes, the next one waits');
    assert.ok(events.includes('pausing'));

    await tick();
    assert.strictEqual(ran, 1, 'still waiting while paused');
    assert.strictEqual(events.filter(type => type === 'paused').length, 1);

    control.resume();
    await run;
    assert.strictEqual(ran, 3, 'each step ran once: no repeated model call or tool');
    assert.strictEqual(events.filter(type => type === 'resumed').length, 1);
    assert.strictEqual(events.filter(type => type === 'paused').length, 1);
  });

  it('does not repeat work when pause is requested during an earlier step', async () => {
    const control = createRunControl();
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let calls = 0;
    const run = (async () => {
      await gate;                // a model call in flight
      calls += 1;
      await control.checkpoint();
      calls += 1;
    })();

    control.pause();
    release();
    await tick();
    assert.strictEqual(calls, 1, 'the in-flight call finishes and is not sent again');
    control.resume();
    await run;
    assert.strictEqual(calls, 2);
  });

  it('toggle pauses and resumes the same run', async () => {
    const control = createRunControl();
    assert.strictEqual(control.toggle(), 'paused');
    assert.strictEqual(control.paused, true);
    assert.strictEqual(control.toggle(), 'running');
    assert.strictEqual(control.paused, false);
  });

  it('cancel releases a waiting checkpoint and throws ControlCancelled', async () => {
    const control = createRunControl();
    control.pause();
    const waiting = control.checkpoint();
    const settled = assert.rejects(waiting, ControlCancelled);
    control.cancel();
    await settled;
    assert.strictEqual(control.state, 'cancelled');
    await assert.rejects(control.checkpoint(), ControlCancelled);
  });

  it('an aborted request never leaves a waiter behind', async () => {
    const control = createRunControl();
    const aborter = new AbortController();
    control.pause();
    const waiting = control.checkpoint(aborter.signal);
    const settled = assert.rejects(waiting, ControlCancelled);
    aborter.abort();
    await settled;
    assert.strictEqual(control.waiting, false);
  });

  it('runs straight through when nobody pauses', async () => {
    const control = createRunControl();
    let steps = 0;
    for (let i = 0; i < 5; i++) {
      await control.checkpoint();
      steps += 1;
    }
    assert.strictEqual(steps, 5);
    assert.strictEqual(control.state, 'running');
  });
});
