-- Running counts, so the standing (you placed Nth of Y) never re-reads the day.
--
-- Until now every submit walked one row per player already on the board to
-- work out the rank and the field size, so a day cost about players squared
-- over two rows read (D1 bills rows read against a shared daily allowance -
-- see docs/OPERATIONS.md, D1 read budget). After this migration both numbers
-- come from ONE row.
--
--   day_best  one row per (board, date, player): that player's best total.
--             The board counts each player once, at their best, even when
--             they hold several rows (a replay on a changed lineup).
--   day_hist  one row per (board, date): `counts` is a JSON object mapping a
--             total (key s450 for 450) to how many players have exactly
--             that best. Field size is the sum of the values. The rank of a
--             total is one more than the sum over higher totals.
--
-- Three triggers on `scores` keep both exact, in the same transaction as the
-- change, whoever makes it: a submit (insert or keep-max upsert), a sign-in
-- folding a device into an account (insert, update, delete), the retention
-- prune (delete). Each one re-derives the affected player's best from that
-- player's own rows - a keyed lookup - and moves one count.
--
-- Keep the two trigger-body keywords in upper case and the line endings as
-- LF, and keep statement terminators and those keywords out of comments: the
-- remote migration path of D1 splits statements itself and has mishandled
-- trigger bodies otherwise. A test pins this (leaderboard-db.test.mjs).

CREATE TABLE IF NOT EXISTS day_best (
  board     TEXT    NOT NULL,
  date      TEXT    NOT NULL,
  client_id TEXT    NOT NULL,
  score     INTEGER NOT NULL,
  PRIMARY KEY (board, date, client_id)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS day_hist (
  board  TEXT NOT NULL,
  date   TEXT NOT NULL,
  counts TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (board, date)
) WITHOUT ROWID;

-- Each trigger runs the same five steps for one (board, date, player):
--   1. take the player out of the count for their recorded best, if any
--   2. forget the recorded best
--   3. record the best again from the rows that exist now, if any
--   4. make sure the day has a counts row, if the player still has a best
--   5. put the player into the count for that best
-- MAX(+score): the plus keeps the lookup on the primary key instead of the
-- (board, date, score) index, which would walk the day from the top.
-- Step 4 guards with NOT EXISTS, not INSERT OR IGNORE: inside a trigger the
-- conflict handling of the statement that fired it wins, and the submit is
-- an upsert, so OR IGNORE would abort on the second result of a day.

CREATE TRIGGER IF NOT EXISTS scores_counts_insert AFTER INSERT ON scores
BEGIN
  UPDATE day_hist SET counts = json_set(counts,
      '$.s' || (SELECT score FROM day_best WHERE board = NEW.board AND date = NEW.date AND client_id = NEW.client_id),
      COALESCE(json_extract(counts, '$.s' || (SELECT score FROM day_best WHERE board = NEW.board AND date = NEW.date AND client_id = NEW.client_id)), 0) - 1)
    WHERE board = NEW.board AND date = NEW.date
      AND EXISTS (SELECT 1 FROM day_best WHERE board = NEW.board AND date = NEW.date AND client_id = NEW.client_id);
  DELETE FROM day_best WHERE board = NEW.board AND date = NEW.date AND client_id = NEW.client_id;
  INSERT INTO day_best (board, date, client_id, score)
    SELECT NEW.board, NEW.date, NEW.client_id, MAX(+score) FROM scores
    WHERE board = NEW.board AND date = NEW.date AND client_id = NEW.client_id
    HAVING COUNT(*) > 0;
  INSERT INTO day_hist (board, date, counts)
    SELECT NEW.board, NEW.date, '{}'
    WHERE EXISTS (SELECT 1 FROM day_best WHERE board = NEW.board AND date = NEW.date AND client_id = NEW.client_id)
      AND NOT EXISTS (SELECT 1 FROM day_hist WHERE board = NEW.board AND date = NEW.date);
  UPDATE day_hist SET counts = json_set(counts,
      '$.s' || (SELECT score FROM day_best WHERE board = NEW.board AND date = NEW.date AND client_id = NEW.client_id),
      COALESCE(json_extract(counts, '$.s' || (SELECT score FROM day_best WHERE board = NEW.board AND date = NEW.date AND client_id = NEW.client_id)), 0) + 1)
    WHERE board = NEW.board AND date = NEW.date
      AND EXISTS (SELECT 1 FROM day_best WHERE board = NEW.board AND date = NEW.date AND client_id = NEW.client_id);
END;

CREATE TRIGGER IF NOT EXISTS scores_counts_delete AFTER DELETE ON scores
BEGIN
  UPDATE day_hist SET counts = json_set(counts,
      '$.s' || (SELECT score FROM day_best WHERE board = OLD.board AND date = OLD.date AND client_id = OLD.client_id),
      COALESCE(json_extract(counts, '$.s' || (SELECT score FROM day_best WHERE board = OLD.board AND date = OLD.date AND client_id = OLD.client_id)), 0) - 1)
    WHERE board = OLD.board AND date = OLD.date
      AND EXISTS (SELECT 1 FROM day_best WHERE board = OLD.board AND date = OLD.date AND client_id = OLD.client_id);
  DELETE FROM day_best WHERE board = OLD.board AND date = OLD.date AND client_id = OLD.client_id;
  INSERT INTO day_best (board, date, client_id, score)
    SELECT OLD.board, OLD.date, OLD.client_id, MAX(+score) FROM scores
    WHERE board = OLD.board AND date = OLD.date AND client_id = OLD.client_id
    HAVING COUNT(*) > 0;
  INSERT INTO day_hist (board, date, counts)
    SELECT OLD.board, OLD.date, '{}'
    WHERE EXISTS (SELECT 1 FROM day_best WHERE board = OLD.board AND date = OLD.date AND client_id = OLD.client_id)
      AND NOT EXISTS (SELECT 1 FROM day_hist WHERE board = OLD.board AND date = OLD.date);
  UPDATE day_hist SET counts = json_set(counts,
      '$.s' || (SELECT score FROM day_best WHERE board = OLD.board AND date = OLD.date AND client_id = OLD.client_id),
      COALESCE(json_extract(counts, '$.s' || (SELECT score FROM day_best WHERE board = OLD.board AND date = OLD.date AND client_id = OLD.client_id)), 0) + 1)
    WHERE board = OLD.board AND date = OLD.date
      AND EXISTS (SELECT 1 FROM day_best WHERE board = OLD.board AND date = OLD.date AND client_id = OLD.client_id);
END;

-- An update can move a row to another player, day or board, so both the old
-- and the new key are re-derived (the same key twice is harmless).
CREATE TRIGGER IF NOT EXISTS scores_counts_update
AFTER UPDATE OF board, date, client_id, score ON scores
BEGIN
  UPDATE day_hist SET counts = json_set(counts,
      '$.s' || (SELECT score FROM day_best WHERE board = OLD.board AND date = OLD.date AND client_id = OLD.client_id),
      COALESCE(json_extract(counts, '$.s' || (SELECT score FROM day_best WHERE board = OLD.board AND date = OLD.date AND client_id = OLD.client_id)), 0) - 1)
    WHERE board = OLD.board AND date = OLD.date
      AND EXISTS (SELECT 1 FROM day_best WHERE board = OLD.board AND date = OLD.date AND client_id = OLD.client_id);
  DELETE FROM day_best WHERE board = OLD.board AND date = OLD.date AND client_id = OLD.client_id;
  INSERT INTO day_best (board, date, client_id, score)
    SELECT OLD.board, OLD.date, OLD.client_id, MAX(+score) FROM scores
    WHERE board = OLD.board AND date = OLD.date AND client_id = OLD.client_id
    HAVING COUNT(*) > 0;
  INSERT INTO day_hist (board, date, counts)
    SELECT OLD.board, OLD.date, '{}'
    WHERE EXISTS (SELECT 1 FROM day_best WHERE board = OLD.board AND date = OLD.date AND client_id = OLD.client_id)
      AND NOT EXISTS (SELECT 1 FROM day_hist WHERE board = OLD.board AND date = OLD.date);
  UPDATE day_hist SET counts = json_set(counts,
      '$.s' || (SELECT score FROM day_best WHERE board = OLD.board AND date = OLD.date AND client_id = OLD.client_id),
      COALESCE(json_extract(counts, '$.s' || (SELECT score FROM day_best WHERE board = OLD.board AND date = OLD.date AND client_id = OLD.client_id)), 0) + 1)
    WHERE board = OLD.board AND date = OLD.date
      AND EXISTS (SELECT 1 FROM day_best WHERE board = OLD.board AND date = OLD.date AND client_id = OLD.client_id);
  UPDATE day_hist SET counts = json_set(counts,
      '$.s' || (SELECT score FROM day_best WHERE board = NEW.board AND date = NEW.date AND client_id = NEW.client_id),
      COALESCE(json_extract(counts, '$.s' || (SELECT score FROM day_best WHERE board = NEW.board AND date = NEW.date AND client_id = NEW.client_id)), 0) - 1)
    WHERE board = NEW.board AND date = NEW.date
      AND EXISTS (SELECT 1 FROM day_best WHERE board = NEW.board AND date = NEW.date AND client_id = NEW.client_id);
  DELETE FROM day_best WHERE board = NEW.board AND date = NEW.date AND client_id = NEW.client_id;
  INSERT INTO day_best (board, date, client_id, score)
    SELECT NEW.board, NEW.date, NEW.client_id, MAX(+score) FROM scores
    WHERE board = NEW.board AND date = NEW.date AND client_id = NEW.client_id
    HAVING COUNT(*) > 0;
  INSERT INTO day_hist (board, date, counts)
    SELECT NEW.board, NEW.date, '{}'
    WHERE EXISTS (SELECT 1 FROM day_best WHERE board = NEW.board AND date = NEW.date AND client_id = NEW.client_id)
      AND NOT EXISTS (SELECT 1 FROM day_hist WHERE board = NEW.board AND date = NEW.date);
  UPDATE day_hist SET counts = json_set(counts,
      '$.s' || (SELECT score FROM day_best WHERE board = NEW.board AND date = NEW.date AND client_id = NEW.client_id),
      COALESCE(json_extract(counts, '$.s' || (SELECT score FROM day_best WHERE board = NEW.board AND date = NEW.date AND client_id = NEW.client_id)), 0) + 1)
    WHERE board = NEW.board AND date = NEW.date
      AND EXISTS (SELECT 1 FROM day_best WHERE board = NEW.board AND date = NEW.date AND client_id = NEW.client_id);
END;

-- Backfill from the rows already stored, AFTER the triggers exist (the old
-- worker keeps taking results while this file runs, and a result landing
-- between a backfill and the triggers would be missed for good). It never
-- empties a table, so the counts stay usable at every moment of a re-run
-- with the new worker live. Four statements, each one atomic and each one
-- correct on its own whatever was written just before it:
--   1 and 2 make day_best equal to the score rows (from then on the triggers
--     keep every player row exact, whatever day_hist says)
--   3 rebuilds the counts of every day from day_best in one statement, and
--     in that same statement blanks the row of a day nobody is on - left for
--     statement 4 alone, a result arriving in between would be added on top
--     of that stale row and then kept
--   4 drops the counts row of a day nobody is on any more
-- These are top-level statements, not trigger bodies, so OR REPLACE is safe
-- here. Safe to run again at any time - it is also the repair if the check
-- in docs/OPERATIONS.md ever finds a difference.
DELETE FROM day_best WHERE NOT EXISTS (
  SELECT 1 FROM scores s
  WHERE s.board = day_best.board AND s.date = day_best.date
    AND s.client_id = day_best.client_id);

INSERT OR REPLACE INTO day_best (board, date, client_id, score)
  SELECT board, date, client_id, MAX(score) FROM scores
  GROUP BY board, date, client_id;

INSERT OR REPLACE INTO day_hist (board, date, counts)
  SELECT board, date, json_group_object('s' || score, n) FROM (
    SELECT board, date, score, COUNT(*) AS n FROM day_best
    GROUP BY board, date, score
  ) GROUP BY board, date
  UNION ALL
  SELECT board, date, '{}' FROM day_hist h WHERE NOT EXISTS (
    SELECT 1 FROM day_best b WHERE b.board = h.board AND b.date = h.date);

DELETE FROM day_hist WHERE NOT EXISTS (
  SELECT 1 FROM day_best b
  WHERE b.board = day_hist.board AND b.date = day_hist.date);
