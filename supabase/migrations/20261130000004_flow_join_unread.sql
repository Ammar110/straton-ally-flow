-- A single backfill transaction gave new DM memberships and messages the same
-- now() timestamp. Give future notices an actual insertion time and repair only
-- memberships that have not been marked read since the backfill.

CREATE OR REPLACE FUNCTION private.timestamp_flow_join_notice()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.author_kind = 'system' AND NEW.metadata ->> 'event' = 'user_joined_flow' THEN
    NEW.created_at := pg_catalog.clock_timestamp();
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.timestamp_flow_join_notice() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS timestamp_flow_join_notice ON public.messages;
CREATE TRIGGER timestamp_flow_join_notice
  BEFORE INSERT ON public.messages
  FOR EACH ROW EXECUTE FUNCTION private.timestamp_flow_join_notice();

WITH first_notice AS (
  SELECT channel_id, min(created_at) AS created_at
  FROM public.messages
  WHERE author_kind = 'system' AND metadata ->> 'event' = 'user_joined_flow'
  GROUP BY channel_id
)
UPDATE public.channel_members cm
SET last_read_at = first_notice.created_at - interval '1 microsecond'
FROM first_notice
WHERE cm.channel_id = first_notice.channel_id
  AND cm.joined_at = first_notice.created_at
  AND cm.last_read_at = first_notice.created_at;
