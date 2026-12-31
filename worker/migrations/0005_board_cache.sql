-- One row per (board, date): a snapshot of that day's board, so a leaderboard
-- read costs ONE row instead of re-reading every score of the day.
--
-- Why: D1 bills rows READ, the Workers Free plan allows 5,000,000 a day
-- across the whole account, and the board read was O(players) per request —
-- O(players²) over a day. On 2026-12-30 (~800 players) this worker alone read
-- ~6M rows in 24 h and the account hit 81% of the cap within five hours.
--
-- `payload` is JSON: the top list as the read returns it, plus `bests` (every
-- player's best score, descending) so the rank of any score and the field
-- size come from the snapshot too. `floor` is the lowest score on the top
-- list, or -1 while the list is not full: a submit that beats it drops the
-- row, so a player who makes the list sees themselves at once
-- (leaderboard-lib.mjs: boardSnapshot / dropSnapshotIfListed).

CREATE TABLE IF NOT EXISTS board_cache (
  board      TEXT    NOT NULL,
  date       TEXT    NOT NULL,           -- YYYY-MM-DD
  updated_at INTEGER NOT NULL,           -- epoch ms
  floor      INTEGER NOT NULL,
  payload    TEXT    NOT NULL,
  PRIMARY KEY (board, date)
);
