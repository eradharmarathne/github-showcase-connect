-- Commission Management: the management company's commission per booking.
-- Only the tenant owner and the people the owner lists in commission_viewers can
-- see it. The list is not self-editable (unlike user_permissions), and the data
-- comes from a SECURITY DEFINER function that checks access on the server.

CREATE TABLE IF NOT EXISTS public.commission_viewers (
	tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
	profile_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
	granted_at timestamptz NOT NULL DEFAULT now(),
	PRIMARY KEY (tenant_id, profile_id)
);

ALTER TABLE public.commission_viewers ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS commission_viewers_read_own ON public.commission_viewers;
CREATE POLICY commission_viewers_read_own ON public.commission_viewers
	FOR SELECT TO authenticated
	USING (profile_id = auth.uid());

DROP POLICY IF EXISTS commission_viewers_owner_manage ON public.commission_viewers;
CREATE POLICY commission_viewers_owner_manage ON public.commission_viewers
	FOR ALL TO authenticated
	USING (EXISTS (SELECT 1 FROM public.tenants t WHERE t.id = commission_viewers.tenant_id AND t.owner_profile_id = auth.uid()))
	WITH CHECK (EXISTS (SELECT 1 FROM public.tenants t WHERE t.id = commission_viewers.tenant_id AND t.owner_profile_id = auth.uid()));

REVOKE ALL ON public.commission_viewers FROM anon;

CREATE OR REPLACE FUNCTION public.can_view_commission()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
	SELECT EXISTS (
		SELECT 1
		FROM profiles p
		JOIN tenants t ON t.id = p.tenant_id
		WHERE p.id = auth.uid()
		  AND (
			t.owner_profile_id = p.id
			OR EXISTS (SELECT 1 FROM commission_viewers cv WHERE cv.tenant_id = t.id AND cv.profile_id = p.id)
		  )
	);
$$;

CREATE OR REPLACE FUNCTION public.get_commission_report(
	p_location_id uuid,
	p_from date,
	p_to date
)
RETURNS TABLE (
	reservation_id uuid,
	reservation_number text,
	guest_name text,
	check_in_date date,
	check_out_date date,
	nights integer,
	status text,
	booking_source text,
	currency text,
	earnings numeric,
	agent_name text,
	commission_rate numeric,
	commission numeric,
	paid_amount numeric
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
	v_tenant uuid;
BEGIN
	SELECT p.tenant_id INTO v_tenant FROM profiles p WHERE p.id = auth.uid();

	IF v_tenant IS NULL OR NOT public.can_view_commission() THEN
		RAISE EXCEPTION 'Not allowed to view commission' USING ERRCODE = '42501';
	END IF;

	IF NOT EXISTS (SELECT 1 FROM locations l WHERE l.id = p_location_id AND l.tenant_id = v_tenant) THEN
		RAISE EXCEPTION 'Location not found' USING ERRCODE = '42501';
	END IF;

	RETURN QUERY
	SELECT
		r.id,
		r.reservation_number,
		r.guest_name,
		r.check_in_date,
		r.check_out_date,
		r.nights,
		r.status::text,
		r.booking_source,
		r.currency,
		r.total_amount,
		a.name,
		COALESCE(a.commission_rate, 0),
		ROUND(r.total_amount * COALESCE(a.commission_rate, 0) / 100, 2),
		r.paid_amount
	FROM reservations r
	LEFT JOIN agents a ON a.id = r.agent_id
	WHERE r.tenant_id = v_tenant
	  AND r.location_id = p_location_id
	  AND r.status <> 'cancelled'
	  AND r.check_in_date >= p_from
	  AND r.check_in_date <= p_to
	ORDER BY r.check_in_date;
END;
$$;

REVOKE ALL ON FUNCTION public.can_view_commission() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_view_commission() TO authenticated;
REVOKE ALL ON FUNCTION public.get_commission_report(uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_commission_report(uuid, date, date) TO authenticated;
