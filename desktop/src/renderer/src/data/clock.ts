export const clock = {
  now: () => Date.now(),
  every: (ms: number, fn: () => void) => {
    const timer = setInterval(fn, ms);
    return () => clearInterval(timer);
  },
  after: (ms: number, fn: () => void) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};
