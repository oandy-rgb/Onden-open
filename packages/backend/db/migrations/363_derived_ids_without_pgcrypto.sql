-- 363: the database computes SHA-1 itself for the ids it derives (onden_uuid5), instead of asking pgcrypto
--
-- WHY
--   In a browser on WebKit (Safari, every browser on an iPhone or iPad) pgcrypto's digest() sometimes never works: from the
--   start of that database on, every call answers "Cipher cannot be initialized", and only opening the database again helps.
--   Seen in Playwright's WebKit in 2 to 4 of 60 opens of a plain PGlite with our packaged database, and in 7 of 28 first opens
--   of the browser app, never in Chromium or Firefox. A first open then ended at "the local version could not be opened",
--   and a later one could not make a space or record a first review. Postgres's own functions (sha256, md5) are not affected,
--   but it has no SHA-1 of its own, and the ids are version 5 UUIDs: they must stay what every other device computes.
--
-- WHAT THIS CHANGES
--   onden_sha1(bytea)   new: SHA-1 (FIPS 180-4) in PL/pgSQL. For the short names ids are derived from, not for files.
--   onden_uuid5(uuid, text)   the same ids as before, through onden_sha1.
--
-- WHAT THIS CONVERTS: nothing. No row is read or rewritten. TIME: two function definitions.
--
-- Rolling back in place: run the definition of onden_uuid5 from migration 201 again, DROP FUNCTION onden_sha1(bytea), then
--   remove this migration's row (version '363_derived_ids_without_pgcrypto') from schema_migrations.

CREATE OR REPLACE FUNCTION onden_sha1(p_data bytea) RETURNS bytea AS $$
DECLARE
  m32 constant bigint := 4294967295;
  -- the text, a 1 bit, zeros up to 8 bytes short of a whole 64-byte block, the length in bits
  msg constant bytea := p_data || '\x80'::bytea
    || decode(repeat('00', (119 - length(p_data) % 64) % 64), 'hex') || int8send(length(p_data)::bigint * 8);
  h bigint[] := ARRAY[1732584193, 4023233417, 2562383102, 271733878, 3285377520];
  w bigint[];
  a bigint; b bigint; c bigint; d bigint; e bigint; f bigint; k bigint; t bigint; x bigint;
BEGIN
  FOR block IN 0 .. length(msg) / 64 - 1 LOOP
    w := ARRAY[]::bigint[];
    a := h[1]; b := h[2]; c := h[3]; d := h[4]; e := h[5];
    FOR i IN 0 .. 79 LOOP
      IF i < 16 THEN
        t := block * 64 + i * 4;
        x := (get_byte(msg, t::int)::bigint << 24) | (get_byte(msg, t::int + 1) << 16) | (get_byte(msg, t::int + 2) << 8) | get_byte(msg, t::int + 3);
      ELSE
        x := w[i - 2] # w[i - 7] # w[i - 13] # w[i - 15];
        x := ((x << 1) | (x >> 31)) & m32;
      END IF;
      w[i + 1] := x;
      IF i < 20 THEN f := (b & c) | ((~b & m32) & d); k := 1518500249;
      ELSIF i < 40 THEN f := b # c # d; k := 1859775393;
      ELSIF i < 60 THEN f := (b & c) | (b & d) | (c & d); k := 2400959708;
      ELSE f := b # c # d; k := 3395469782;
      END IF;
      t := ((((a << 5) | (a >> 27)) & m32) + f + e + k + x) & m32;
      e := d; d := c; c := ((b << 30) | (b >> 2)) & m32; b := a; a := t;
    END LOOP;
    h := ARRAY[(h[1] + a) & m32, (h[2] + b) & m32, (h[3] + c) & m32, (h[4] + d) & m32, (h[5] + e) & m32];
  END LOOP;
  RETURN substring(int8send(h[1]) FROM 5) || substring(int8send(h[2]) FROM 5) || substring(int8send(h[3]) FROM 5)
    || substring(int8send(h[4]) FROM 5) || substring(int8send(h[5]) FROM 5);
END;
$$ LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE;

CREATE OR REPLACE FUNCTION onden_uuid5(p_ns uuid, p_name text) RETURNS uuid AS $$
  SELECT encode(
    set_byte(set_byte(h, 6, (get_byte(h, 6) & 15) | 80), 8, (get_byte(h, 8) & 63) | 128), 'hex')::uuid
  FROM (SELECT substring(onden_sha1(uuid_send(p_ns) || convert_to(p_name, 'UTF8')) from 1 for 16) AS h) x
$$ LANGUAGE sql IMMUTABLE;
