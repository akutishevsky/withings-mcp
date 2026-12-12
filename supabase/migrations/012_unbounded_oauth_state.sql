-- Store the OAuth `state` a client sends whatever its length.
--
-- `state` is opaque to this server: it only has to be handed back unchanged
-- (RFC 6749 §4.1.1), and the spec sets no maximum length. Google's is longer
-- than 255 characters, so saving the session failed and connecting from Gemini
-- ended in a 500 at /authorize.
--
-- VARCHAR to TEXT needs no table rewrite, so this is safe on a live table.
ALTER TABLE oauth_sessions ALTER COLUMN state TYPE TEXT;
