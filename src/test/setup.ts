/**
 * Runs before every test file (vite.config.ts `setupFiles`).
 *
 * No test may pass or fail on how long it took. Testing Library's `findBy*`
 * and `waitFor` give up after one second by default, which is a verdict on
 * the runner, not on the code: the same tree runs several times slower on one
 * CI runner than on another. A wait that is going to succeed returns as soon
 * as it does, so a long limit costs nothing on a passing run.
 */
// Below the 30 s test limit, so a wait that fails reports what it was
// waiting for and not a bare timeout.
export const WAIT_MS = 20_000

// Only the render tests have a DOM; the rest run in Node and never wait.
if (typeof document !== 'undefined') {
  const { configure } = await import('@testing-library/react')
  configure({ asyncUtilTimeout: WAIT_MS })
}
