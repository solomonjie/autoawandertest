export function createInputController({ target, isActive, onJump }) {
  const handler = (event) => {
    if (event.code !== 'Space') return;
    if (!isActive()) return;
    if (typeof event.preventDefault === 'function') event.preventDefault();
    if (event.repeat) return;
    onJump();
  };
  target.addEventListener('keydown', handler, { passive: false });
  return {
    dispose() {
      target.removeEventListener('keydown', handler);
    },
  };
}
