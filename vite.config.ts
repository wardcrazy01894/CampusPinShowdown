import { execSync } from 'child_process'
import { defineConfig, configDefaults } from 'vitest/config'
import react from '@vitejs/plugin-react'

// `base` is the repo name because the site is served as a GitHub Pages PROJECT
// Served at the apex of the custom domain (https://campuspinshowdown.com/),
// so the base is '/'. (It was '/CampusPinShowdown/' while the site was a
// GitHub Pages project page; public/CNAME carries the domain.)

function getBuildHash(): string {
  try {
    return execSync('git rev-parse --short HEAD').toString().trim()
  } catch {
    return 'dev'
  }
}

const BUILD_HASH = getBuildHash()

export default defineConfig({
  base: '/',
  plugins: [
    react(),
    {
      // Emit version.json so the client can detect a new deploy on tab focus.
      name: 'version-json',
      generateBundle() {
        this.emitFile({
          type: 'asset',
          fileName: 'version.json',
          source: JSON.stringify({ hash: BUILD_HASH }),
        })
      },
    },
  ],
  define: {
    // Replaced at build time; lets the client compare against version.json.
    'import.meta.env.VITE_BUILD_HASH': JSON.stringify(BUILD_HASH),
  },
  test: {
    // Don't collect tests from isolated subagent/reviewer worktrees — their full
    // repo copies would otherwise double the local test count. CI is unaffected
    // (clean checkout, no worktrees).
    exclude: [...configDefaults.exclude, '**/.claude/worktrees/**'],
    // Thirty seconds a test, not the default five. A limit is here to
    // stop a test that has hung, never to judge one that is slow: the same
    // tree runs several times slower on one CI runner than on another, and a
    // test that passed its pull request must pass again on main and in the
    // deploy (WhereHePlay lost a deploy to the default on 2026-12-22).
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // One more go for a test that hit the limit, and only for that: a real
    // failure is never retried, so retrying cannot hide a wrong answer.
    retry: { count: 1, condition: /timed out in \d+ms/ },
    // The same rule for Testing Library's one-second waits.
    setupFiles: ['src/test/setup.ts'],
  },
})
