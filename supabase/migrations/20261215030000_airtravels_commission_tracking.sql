-- Management commission (AirTravels) tracking.
--
-- Agreed basis: commission = (guest paid - platform fee - bank/card charges) x rate.
-- total_amount stays what the property is owed (guest paid - platform fee), so payments
-- keep settling against it. gross_amount is what the guest paid; it is what the guest
-- sees on printed reservation details.

ALTER TABLE public.reservations
	ADD COLUMN IF NOT EXISTS gross_amount numeric(14, 2),
	ADD COLUMN IF NOT EXISTS platform_fee numeric(14, 2) NOT NULL DEFAULT 0,
	ADD COLUMN IF NOT EXISTS bank_charges numeric(14, 2) NOT NULL DEFAULT 0;

COMMENT ON COLUMN public.reservations.gross_amount IS 'Amount the guest paid (before platform fee). NULL = total_amount + platform_fee.';
COMMENT ON COLUMN public.reservations.platform_fee IS 'Fee kept by the booking platform (Airbnb, Booking.com, ...).';
COMMENT ON COLUMN public.reservations.bank_charges IS 'Bank, card or transfer charges on receiving the money.';

-- Default commission agent per booking source. A tenant opts in by having rows here;
-- '*' is the fallback for any other source.
CREATE TABLE IF NOT EXISTS public.commission_agent_defaults (
	tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
	booking_source text NOT NULL,
	agent_id uuid NOT NULL REFERENCES public.agents(id) ON DELETE CASCADE,
	PRIMARY KEY (tenant_id, booking_source)
);

CREATE TABLE IF NOT EXISTS public.commission_payouts (
	id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
	location_id uuid REFERENCES public.locations(id) ON DELETE SET NULL,
	paid_on date NOT NULL,
	amount numeric(14, 2) NOT NULL CHECK (amount >= 0),
	method text,
	reference text,
	note text,
	created_by uuid DEFAULT auth.uid(),
	created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.commission_allocations (
	reservation_id uuid PRIMARY KEY REFERENCES public.reservations(id) ON DELETE CASCADE,
	payout_id uuid NOT NULL REFERENCES public.commission_payouts(id) ON DELETE CASCADE,
	tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
	amount numeric(14, 2) NOT NULL,
	note text,
	created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS commission_allocations_payout_idx ON public.commission_allocations(payout_id);

ALTER TABLE public.commission_agent_defaults ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commission_payouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commission_allocations ENABLE ROW LEVEL SECURITY;

-- Only the owner and listed commission viewers, within their own tenant.
DROP POLICY IF EXISTS commission_agent_defaults_viewers ON public.commission_agent_defaults;
CREATE POLICY commission_agent_defaults_viewers ON public.commission_agent_defaults
	FOR ALL TO authenticated
	USING (public.can_view_commission() AND tenant_id = (SELECT p.tenant_id FROM public.profiles p WHERE p.id = auth.uid()))
	WITH CHECK (public.can_view_commission() AND tenant_id = (SELECT p.tenant_id FROM public.profiles p WHERE p.id = auth.uid()));

DROP POLICY IF EXISTS commission_payouts_viewers ON public.commission_payouts;
CREATE POLICY commission_payouts_viewers ON public.commission_payouts
	FOR ALL TO authenticated
	USING (public.can_view_commission() AND tenant_id = (SELECT p.tenant_id FROM public.profiles p WHERE p.id = auth.uid()))
	WITH CHECK (public.can_view_commission() AND tenant_id = (SELECT p.tenant_id FROM public.profiles p WHERE p.id = auth.uid()));

DROP POLICY IF EXISTS commission_allocations_viewers ON public.commission_allocations;
CREATE POLICY commission_allocations_viewers ON public.commission_allocations
	FOR ALL TO authenticated
	USING (public.can_view_commission() AND tenant_id = (SELECT p.tenant_id FROM public.profiles p WHERE p.id = auth.uid()))
	WITH CHECK (public.can_view_commission() AND tenant_id = (SELECT p.tenant_id FROM public.profiles p WHERE p.id = auth.uid()));

REVOKE ALL ON public.commission_agent_defaults, public.commission_payouts, public.commission_allocations FROM anon;

-- Commission base for one reservation.
CREATE OR REPLACE FUNCTION public.commission_base(
	p_total numeric,
	p_gross numeric,
	p_platform_fee numeric,
	p_bank_charges numeric
)
RETURNS numeric
LANGUAGE sql
IMMUTABLE
AS $$
	SELECT COALESCE(p_gross, p_total + COALESCE(p_platform_fee, 0))
		- COALESCE(p_platform_fee, 0)
		- COALESCE(p_bank_charges, 0);
$$;

-- For tenants that opted in: pick the commission agent from the booking source and
-- keep agent_commission equal to base x rate.
CREATE OR REPLACE FUNCTION public.apply_commission_defaults()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
	v_old_default uuid;
	v_new_default uuid;
	v_rate numeric;
BEGIN
	IF NOT EXISTS (SELECT 1 FROM commission_agent_defaults d WHERE d.tenant_id = NEW.tenant_id) THEN
		RETURN NEW;
	END IF;

	SELECT COALESCE(
		(SELECT d.agent_id FROM commission_agent_defaults d WHERE d.tenant_id = NEW.tenant_id AND d.booking_source = COALESCE(NEW.booking_source, 'direct')),
		(SELECT d.agent_id FROM commission_agent_defaults d WHERE d.tenant_id = NEW.tenant_id AND d.booking_source = '*')
	) INTO v_new_default;

	IF TG_OP = 'UPDATE' THEN
		SELECT COALESCE(
			(SELECT d.agent_id FROM commission_agent_defaults d WHERE d.tenant_id = OLD.tenant_id AND d.booking_source = COALESCE(OLD.booking_source, 'direct')),
			(SELECT d.agent_id FROM commission_agent_defaults d WHERE d.tenant_id = OLD.tenant_id AND d.booking_source = '*')
		) INTO v_old_default;
	END IF;

	-- No agent yet, or the agent was only the default for the previous source.
	IF NEW.agent_id IS NULL
		OR (TG_OP = 'UPDATE'
			AND NEW.booking_source IS DISTINCT FROM OLD.booking_source
			AND NEW.agent_id IS NOT DISTINCT FROM OLD.agent_id
			AND OLD.agent_id IS NOT DISTINCT FROM v_old_default) THEN
		NEW.agent_id := v_new_default;
	END IF;

	IF NEW.agent_id IS NOT NULL THEN
		SELECT a.commission_rate INTO v_rate FROM agents a WHERE a.id = NEW.agent_id AND a.tenant_id = NEW.tenant_id;
		NEW.agent_commission := ROUND(
			public.commission_base(NEW.total_amount, NEW.gross_amount, NEW.platform_fee, NEW.bank_charges) * COALESCE(v_rate, 0) / 100,
			2
		);
	END IF;

	RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trigger_apply_commission_defaults ON public.reservations;
CREATE TRIGGER trigger_apply_commission_defaults
	BEFORE INSERT OR UPDATE ON public.reservations
	FOR EACH ROW EXECUTE FUNCTION public.apply_commission_defaults();

-- Report: return type changes, so drop and recreate.
DROP FUNCTION IF EXISTS public.get_commission_report(uuid, date, date);

CREATE FUNCTION public.get_commission_report(
	p_location_id uuid,
	p_from date,
	p_to date
)
RETURNS TABLE (
	reservation_id uuid,
	reservation_number text,
	guest_name text,
	guest_nationality text,
	adults integer,
	check_in_date date,
	check_out_date date,
	nights integer,
	status text,
	booking_source text,
	currency text,
	gross_amount numeric,
	platform_fee numeric,
	bank_charges numeric,
	total_amount numeric,
	commission_base numeric,
	agent_name text,
	commission_rate numeric,
	commission numeric,
	paid_commission numeric,
	payout_id uuid,
	paid_on date,
	payout_reference text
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
		r.guest_nationality,
		r.adults,
		r.check_in_date,
		r.check_out_date,
		r.nights,
		r.status::text,
		r.booking_source,
		r.currency,
		COALESCE(r.gross_amount, r.total_amount + r.platform_fee),
		r.platform_fee,
		r.bank_charges,
		r.total_amount,
		public.commission_base(r.total_amount, r.gross_amount, r.platform_fee, r.bank_charges),
		a.name,
		COALESCE(a.commission_rate, 0),
		ROUND(public.commission_base(r.total_amount, r.gross_amount, r.platform_fee, r.bank_charges) * COALESCE(a.commission_rate, 0) / 100, 2),
		ca.amount,
		cp.id,
		cp.paid_on,
		cp.reference
	FROM reservations r
	LEFT JOIN agents a ON a.id = r.agent_id
	LEFT JOIN commission_allocations ca ON ca.reservation_id = r.id
	LEFT JOIN commission_payouts cp ON cp.id = ca.payout_id
	WHERE r.tenant_id = v_tenant
	  AND r.location_id = p_location_id
	  AND r.status <> 'cancelled'
	  AND r.check_in_date >= p_from
	  AND r.check_in_date <= p_to
	ORDER BY r.check_in_date, r.created_at;
END;
$$;

-- Record a commission payment and mark the given bookings as paid with their
-- current commission. Returns the payout id.
CREATE OR REPLACE FUNCTION public.record_commission_payout(
	p_location_id uuid,
	p_paid_on date,
	p_reservation_ids uuid[],
	p_method text DEFAULT NULL,
	p_reference text DEFAULT NULL,
	p_note text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
	v_tenant uuid;
	v_payout uuid;
	v_total numeric;
BEGIN
	SELECT p.tenant_id INTO v_tenant FROM profiles p WHERE p.id = auth.uid();

	IF v_tenant IS NULL OR NOT public.can_view_commission() THEN
		RAISE EXCEPTION 'Not allowed to record commission' USING ERRCODE = '42501';
	END IF;

	IF p_reservation_ids IS NULL OR array_length(p_reservation_ids, 1) IS NULL THEN
		RAISE EXCEPTION 'Select at least one booking';
	END IF;

	IF EXISTS (
		SELECT 1 FROM unnest(p_reservation_ids) AS x(id)
		LEFT JOIN reservations r ON r.id = x.id AND r.tenant_id = v_tenant AND r.location_id = p_location_id
		WHERE r.id IS NULL
	) THEN
		RAISE EXCEPTION 'Booking not found in this location' USING ERRCODE = '42501';
	END IF;

	IF EXISTS (SELECT 1 FROM commission_allocations ca WHERE ca.reservation_id = ANY (p_reservation_ids)) THEN
		RAISE EXCEPTION 'One or more bookings are already marked as paid';
	END IF;

	SELECT COALESCE(SUM(ROUND(public.commission_base(r.total_amount, r.gross_amount, r.platform_fee, r.bank_charges) * COALESCE(a.commission_rate, 0) / 100, 2)), 0)
	INTO v_total
	FROM reservations r
	LEFT JOIN agents a ON a.id = r.agent_id
	WHERE r.id = ANY (p_reservation_ids);

	INSERT INTO commission_payouts (tenant_id, location_id, paid_on, amount, method, reference, note)
	VALUES (v_tenant, p_location_id, p_paid_on, v_total, p_method, p_reference, p_note)
	RETURNING id INTO v_payout;

	INSERT INTO commission_allocations (reservation_id, payout_id, tenant_id, amount)
	SELECT r.id, v_payout, v_tenant,
		ROUND(public.commission_base(r.total_amount, r.gross_amount, r.platform_fee, r.bank_charges) * COALESCE(a.commission_rate, 0) / 100, 2)
	FROM reservations r
	LEFT JOIN agents a ON a.id = r.agent_id
	WHERE r.id = ANY (p_reservation_ids);

	RETURN v_payout;
END;
$$;

REVOKE ALL ON FUNCTION public.get_commission_report(uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_commission_report(uuid, date, date) TO authenticated;
REVOKE ALL ON FUNCTION public.record_commission_payout(uuid, date, uuid[], text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_commission_payout(uuid, date, uuid[], text, text, text) TO authenticated;
REVOKE ALL ON FUNCTION public.apply_commission_defaults() FROM PUBLIC, anon, authenticated;
