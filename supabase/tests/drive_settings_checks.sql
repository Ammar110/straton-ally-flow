-- Checks for 20261201235900_drive_settings.sql. Every line must say PASS.
-- Rolls itself back, but never run it on production.
BEGIN;
CREATE TEMP TABLE r(n serial, check_name text, passed boolean);
CREATE TEMP TABLE ids(k text PRIMARY KEY, id uuid DEFAULT gen_random_uuid());
INSERT INTO ids(k) VALUES ('adm'), ('emp'), ('gone');
INSERT INTO auth.users(id, email) SELECT id, k || '-settings@example.test' FROM ids;
INSERT INTO public.profiles(id, email, full_name) SELECT id, k || '-settings@example.test', k FROM ids ON CONFLICT (id) DO NOTHING;
INSERT INTO public.user_roles(user_id, role) SELECT id, 'admin' FROM ids WHERE k IN ('adm', 'gone') ON CONFLICT DO NOTHING;
DELETE FROM public.user_roles WHERE user_id = (SELECT id FROM ids WHERE k = 'emp') AND role = 'admin';
UPDATE public.profiles SET status = 'active' WHERE id IN (SELECT id FROM ids WHERE k IN ('adm', 'emp'));
UPDATE public.profiles SET status = 'inactive' WHERE id = (SELECT id FROM ids WHERE k = 'gone');
DELETE FROM private.drive_settings;
DELETE FROM private.drive_uploads;

CREATE FUNCTION pg_temp.i(_k text) RETURNS uuid LANGUAGE sql AS $$ SELECT id FROM ids WHERE k = _k $$;
CREATE FUNCTION pg_temp.save(_k text, _account text, _channel text, _key text, _sealed text DEFAULT 's') RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  PERFORM public.drive_server_save_settings(pg_temp.i(_k), _sealed, _account, 'Name', _channel, '-7', repeat(_key, 64));
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN RETURN SQLSTATE;
END $$;
CREATE FUNCTION pg_temp.ok(_name text, _passed boolean) RETURNS void LANGUAGE sql AS $$ INSERT INTO r(check_name, passed) VALUES (_name, COALESCE(_passed, false)) $$;

SELECT pg_temp.ok('nothing is saved at first', public.drive_server_get_settings()->'saved' = 'null'::jsonb);
SELECT pg_temp.ok('an employee is refused', pg_temp.save('emp', '1', '10', 'a') = '42501');
SELECT pg_temp.ok('a deactivated admin is refused', pg_temp.save('gone', '1', '10', 'a') = '42501');
SELECT pg_temp.ok('so is an unknown user', NOT public.drive_server_is_admin(gen_random_uuid()) AND NOT public.drive_server_is_admin(NULL));
SELECT pg_temp.ok('a malformed file key is refused', pg_temp.save('adm', '1', '10', 'z') = '23514');
SELECT pg_temp.ok('an admin can save', pg_temp.save('adm', '1', '10', 'a') = 'ok');
SELECT pg_temp.ok('and the server reads it back', public.drive_server_get_settings()->'saved'->>'channel_id' = '10');
SELECT pg_temp.ok('the file key never changes', pg_temp.save('adm', '1', '10', 'b') = '22023');
SELECT pg_temp.ok('the account can change while nothing is stored', private.drive_has_files() OR pg_temp.save('adm', '2', '20', 'a') = 'ok');
DELETE FROM private.drive_settings;
SELECT pg_temp.save('adm', '1', '10', 'a');
INSERT INTO private.stored_files(kind, scope_id, name, size_bytes, message_id, wrapped_key) VALUES ('chat', gen_random_uuid(), 'f', 1, 987654399999, 'k');
SELECT pg_temp.ok('stored files are noticed', (public.drive_server_get_settings()->>'has_files')::boolean);
SELECT pg_temp.ok('another account is refused then', pg_temp.save('adm', '2', '10', 'a') = '22023');
SELECT pg_temp.ok('and another channel', pg_temp.save('adm', '1', '20', 'a') = '22023');
SELECT pg_temp.ok('signing in again with the same account works', pg_temp.save('adm', '1', '10', 'a', 's2') = 'ok');
SELECT pg_temp.ok('and replaces the sealed part', public.drive_server_get_settings()->'saved'->>'sealed' = 's2');
SELECT pg_temp.ok('there is only ever one row', (SELECT count(*) FROM private.drive_settings) = 1);
SELECT pg_temp.ok('row security is on', (SELECT relrowsecurity FROM pg_class WHERE oid = 'private.drive_settings'::regclass));
SELECT pg_temp.ok(role || ' has no access to ' || what, NOT allowed) FROM (
  SELECT role, 'the table' AS what, has_table_privilege(role, 'private.drive_settings', 'SELECT,INSERT,UPDATE,DELETE') AS allowed
    FROM unnest(ARRAY['anon', 'authenticated']) role
  UNION ALL
  SELECT role, p.oid::regprocedure::text, has_function_privilege(role, p.oid, 'EXECUTE')
    FROM unnest(ARRAY['anon', 'authenticated']) role, pg_proc p
   WHERE p.proname IN ('drive_server_is_admin', 'drive_server_get_settings', 'drive_server_save_settings', 'drive_has_files')
) t;
SELECT pg_temp.ok('the server can use ' || p.proname, has_function_privilege('service_role', p.oid, 'EXECUTE'))
  FROM pg_proc p WHERE p.proname IN ('drive_server_is_admin', 'drive_server_get_settings', 'drive_server_save_settings');
SELECT CASE WHEN passed THEN 'PASS' ELSE 'FAIL' END AS result, check_name FROM r ORDER BY n;
ROLLBACK;
