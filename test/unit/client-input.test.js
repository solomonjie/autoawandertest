import assert from 'node:assert/strict';
import test from 'node:test';
import { createInputController } from '../../public/js/input.js';

function createFakeTarget() {
  const listeners = new Map();
  return {
    listeners,
    addEventListener(type, handler) {
      listeners.set(type, (listeners.get(type) || []).concat(handler));
    },
    removeEventListener(type, handler) {
      listeners.set(type, (listeners.get(type) || []).filter((h) => h !== handler));
    },
    dispatch(event) {
      for (const handler of listeners.get(event.type) || []) handler(event);
    },
  };
}

function spaceEvent(overrides = {}) {
  const state = { prevented: 0 };
  return {
    state,
    event: {
      type: 'keydown',
      code: 'Space',
      repeat: false,
      preventDefault() {
        state.prevented += 1;
      },
      ...overrides,
    },
  };
}

test('输入控制：激活态空格阻止默认滚动并触发跳跃', () => {
  const target = createFakeTarget();
  let jumps = 0;
  let active = true;
  const controller = createInputController({ target, isActive: () => active, onJump: () => { jumps += 1; } });

  const { event, state } = spaceEvent();
  target.dispatch(event);
  assert.equal(state.prevented, 1);
  assert.equal(jumps, 1);

  const nonSpace = spaceEvent({ code: 'KeyW' });
  target.dispatch(nonSpace.event);
  assert.equal(nonSpace.state.prevented, 0);
  assert.equal(jumps, 1);
  const arrow = spaceEvent({ code: 'ArrowUp' });
  target.dispatch(arrow.event);
  assert.equal(arrow.state.prevented, 0);
  assert.equal(jumps, 1);

  controller.dispose();
  const afterDispose = spaceEvent();
  target.dispatch(afterDispose.event);
  assert.equal(afterDispose.state.prevented, 0);
  assert.equal(jumps, 1);
});

test('输入控制：长按 repeat 仅阻止默认不重复触发；非激活态完全不干预', () => {
  const target = createFakeTarget();
  let jumps = 0;
  let active = false;
  const controller = createInputController({ target, isActive: () => active, onJump: () => { jumps += 1; } });

  const inactive = spaceEvent();
  target.dispatch(inactive.event);
  assert.equal(inactive.state.prevented, 0);
  assert.equal(jumps, 0);

  active = true;
  const repeat = spaceEvent({ repeat: true });
  target.dispatch(repeat.event);
  assert.equal(repeat.state.prevented, 1);
  assert.equal(jumps, 0);

  const fresh = spaceEvent();
  target.dispatch(fresh.event);
  assert.equal(fresh.state.prevented, 1);
  assert.equal(jumps, 1);

  active = false;
  const afterInactive = spaceEvent();
  target.dispatch(afterInactive.event);
  assert.equal(afterInactive.state.prevented, 0);
  assert.equal(jumps, 1);
  controller.dispose();
});

test('输入控制：连续两次独立空格按下均触发跳跃（支撑空中连跳），repeat 长按不触发', () => {
  const target = createFakeTarget();
  let jumps = 0;
  const controller = createInputController({ target, isActive: () => true, onJump: () => { jumps += 1; } });

  const first = spaceEvent();
  target.dispatch(first.event);
  assert.equal(first.state.prevented, 1);
  assert.equal(jumps, 1);

  const second = spaceEvent();
  target.dispatch(second.event);
  assert.equal(second.state.prevented, 1);
  assert.equal(jumps, 2);

  const held = spaceEvent({ repeat: true });
  target.dispatch(held.event);
  assert.equal(held.state.prevented, 1);
  assert.equal(jumps, 2);

  controller.dispose();
});
