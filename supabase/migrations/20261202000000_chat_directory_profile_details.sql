-- The profile pane in chat shows a colleague's work details, not just their
-- name and email. The directory already covers everyone in the workspace; this
-- adds the employee record fields the pane reads.
DROP FUNCTION IF EXISTS public.get_chat_directory();
CREATE FUNCTION public.get_chat_directory()
RETURNS TABLE (
  user_id uuid, full_name text, avatar_url text, designation text, email text, status text,
  department_id uuid, department text, employee_id text, phone text, joining_date date
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p.id, p.full_name, p.avatar_url, e.designation,
         CASE WHEN p.status = 'active' THEN p.email ELSE '' END, p.status::text,
         e.department_id, d.name, e.employee_id, e.phone, e.joining_date
  FROM public.profiles p
  LEFT JOIN public.employees e ON e.user_id = p.id
  LEFT JOIN public.departments d ON d.id = e.department_id
  WHERE auth.uid() IS NOT NULL
  ORDER BY p.full_name
$$;
REVOKE ALL ON FUNCTION public.get_chat_directory() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_chat_directory() TO authenticated;

NOTIFY pgrst, 'reload schema';
