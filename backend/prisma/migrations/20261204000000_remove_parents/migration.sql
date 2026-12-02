-- Parents were removed from Classora (Dec 2026), WITHOUT touching existing data:
--   * the `parent` membership role stays valid in the database (the app never creates
--     or uses it any more; such accounts simply have no portal to sign in to);
--   * the old `guardianships` table is left as it is (no longer read or written).
-- Nothing to change here. (An earlier draft deleted parent rows; it was never deployed.)
SELECT 1;
