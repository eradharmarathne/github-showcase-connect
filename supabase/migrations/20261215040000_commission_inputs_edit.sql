-- Edit AirTravels commission inputs per booking from the commission page.
-- commission_rate overrides the agent's rate for one booking; null keeps the
-- agent's rate. update_commission_inputs changes guest paid, platform fee,
-- bank charges and the rate, keeping total = guest paid - platform fee.

ALTER TABLE public.reservations
	ADD COLUMN IF NOT EXISTS commission_rate numeric(5,2)
		CHECK (commission_rate IS NULL OR (commission_rate >= 0 AND commission_rate <= 100));

COMMENT ON COLUMN public.reservations.commission_rate IS
	'AirTravels commission % for this booking; null uses the agent rate.';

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
			public.commission_base(NEW.total_amount, NEW.gross_amount, NEW.platform_fee, NEW.bank_charges) * COALESCE(NEW.commission_rate, v_rate, 0) / 100,
			2
		);
	END IF;

	RETURN NEW;
END;
$$;

-- Report: also returns the agent's own rate, so the page can tell a per-booking
-- rate from the default. Return type changes, so drop and recreate.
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
	payout_reference text,
	agent_rate numeric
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
		COALESCE(r.commission_rate, a.commission_rate, 0),
		ROUND(public.commission_base(r.total_amount, r.gross_amount, r.platform_fee, r.bank_charges) * COALESCE(r.commission_rate, a.commission_rate, 0) / 100, 2),
		ca.amount,
		cp.id,
		cp.paid_on,
		cp.reference,
		COALESCE(a.commission_rate, 0)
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

REVOKE ALL ON FUNCTION public.get_commission_report(uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_commission_report(uuid, date, date) TO authenticated;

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

	SELECT COALESCE(SUM(ROUND(public.commission_base(r.total_amount, r.gross_amount, r.platform_fee, r.bank_charges) * COALESCE(r.commission_rate, a.commission_rate, 0) / 100, 2)), 0)
	INTO v_total
	FROM reservations r
	LEFT JOIN agents a ON a.id = r.agent_id
	WHERE r.id = ANY (p_reservation_ids);

	INSERT INTO commission_payouts (tenant_id, location_id, paid_on, amount, method, reference, note)
	VALUES (v_tenant, p_location_id, p_paid_on, v_total, p_method, p_reference, p_note)
	RETURNING id INTO v_payout;

	INSERT INTO commission_allocations (reservation_id, payout_id, tenant_id, amount)
	SELECT r.id, v_payout, v_tenant,
		ROUND(public.commission_base(r.total_amount, r.gross_amount, r.platform_fee, r.bank_charges) * COALESCE(r.commission_rate, a.commission_rate, 0) / 100, 2)
	FROM reservations r
	LEFT JOIN agents a ON a.id = r.agent_id
	WHERE r.id = ANY (p_reservation_ids);

	RETURN v_payout;
END;
$$;

CREATE OR REPLACE FUNCTION public.update_commission_inputs(
	p_reservation_id uuid,
	p_gross numeric,
	p_platform_fee numeric,
	p_bank_charges numeric,
	p_commission_rate numeric DEFAULT NULL
)
RETURNS numeric
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
	v_tenant uuid;
	v_res reservations%ROWTYPE;
	v_total numeric;
	v_commission numeric;
BEGIN
	SELECT p.tenant_id INTO v_tenant FROM profiles p WHERE p.id = auth.uid();

	IF v_tenant IS NULL OR NOT public.can_view_commission() THEN
		RAISE EXCEPTION 'Not allowed to edit commission' USING ERRCODE = '42501';
	END IF;

	SELECT * INTO v_res FROM reservations r
	WHERE r.id = p_reservation_id AND r.tenant_id = v_tenant
	FOR UPDATE;

	IF NOT FOUND THEN
		RAISE EXCEPTION 'Booking not found' USING ERRCODE = '42501';
	END IF;

	IF p_gross IS NULL OR p_gross < 0
		OR COALESCE(p_platform_fee, 0) < 0
		OR COALESCE(p_bank_charges, 0) < 0 THEN
		RAISE EXCEPTION 'Amounts cannot be negative';
	END IF;

	IF COALESCE(p_platform_fee, 0) + COALESCE(p_bank_charges, 0) > p_gross THEN
		RAISE EXCEPTION 'Platform fee and bank charges are more than the guest paid';
	END IF;

	IF p_commission_rate IS NOT NULL AND (p_commission_rate < 0 OR p_commission_rate > 100) THEN
		RAISE EXCEPTION 'Commission rate must be between 0 and 100';
	END IF;

	v_total := ROUND(p_gross - COALESCE(p_platform_fee, 0), 2);

	IF v_total < COALESCE(v_res.paid_amount, 0) - 0.005 THEN
		RAISE EXCEPTION 'Payments on this booking (%) are more than the new net amount (%). Correct the payments on the reservation first.',
			v_res.paid_amount, v_total;
	END IF;

	UPDATE reservations r SET
		gross_amount = ROUND(p_gross, 2),
		platform_fee = ROUND(COALESCE(p_platform_fee, 0), 2),
		bank_charges = ROUND(COALESCE(p_bank_charges, 0), 2),
		commission_rate = p_commission_rate,
		total_amount = v_total,
		balance_amount = v_total - COALESCE(r.paid_amount, 0),
		room_rate = CASE
			WHEN v_total IS DISTINCT FROM r.total_amount THEN ROUND(v_total / GREATEST(COALESCE(r.nights, 1), 1), 2)
			ELSE r.room_rate
		END
	WHERE r.id = p_reservation_id
	RETURNING r.agent_commission INTO v_commission;

	RETURN v_commission;
END;
$$;

REVOKE ALL ON FUNCTION public.update_commission_inputs(uuid, numeric, numeric, numeric, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_commission_inputs(uuid, numeric, numeric, numeric, numeric) TO authenticated;
