-- Existing positions retain cent allocation until a broker purchase adds
-- sub-cent cost. Persist the precision through partial sales and reloads.
ALTER TABLE lots ADD COLUMN IF NOT EXISTS preserve_subcent_cost boolean NOT NULL DEFAULT false;
