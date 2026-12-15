-- Guest self-service link (/guest/:token)
-- The guest page used direct anon SELECT/UPDATE on reservations, which RLS only
-- limited to "guest_share_token IS NOT NULL": anyone with the public anon key could
-- read or change every shared reservation. These SECURITY DEFINER functions look
-- the reservation up by the exact token and expose only the guest-facing fields.

CREATE OR REPLACE FUNCTION public.guest_reservation_json(p_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
	SELECT jsonb_build_object(
		'id', r.id,
		'reservation_number', r.reservation_number,
		'guest_name', r.guest_name,
		'guest_email', r.guest_email,
		'guest_phone', r.guest_phone,
		'guest_nationality', r.guest_nationality,
		'guest_passport_number', r.guest_passport_number,
		'guest_id_number', r.guest_id_number,
		'guest_address', r.guest_address,
		'booking_source', r.booking_source,
		'adults', r.adults,
		'children', r.children,
		'check_in_date', r.check_in_date,
		'check_out_date', r.check_out_date,
		'nights', r.nights,
		'room_rate', r.room_rate,
		'total_amount', r.total_amount,
		'advance_amount', r.advance_amount,
		'paid_amount', r.paid_amount,
		'balance_amount', r.balance_amount,
		'currency', r.currency,
		'status', r.status,
		'special_requests', r.special_requests,
		'arrival_time', r.arrival_time,
		'guest_privacy_accepted_at', r.guest_privacy_accepted_at,
		'guest_id_photos', COALESCE(r.guest_id_photos, '[]'::jsonb),
		'created_at', r.created_at,
		'rooms', CASE WHEN rm.id IS NULL THEN NULL
			ELSE jsonb_build_object('room_number', rm.room_number, 'room_type', rm.room_type) END,
		'locations', jsonb_build_object('name', l.name)
	)
	FROM reservations r
	LEFT JOIN rooms rm ON rm.id = r.room_id
	LEFT JOIN locations l ON l.id = r.location_id
	WHERE r.id = p_id;
$$;

REVOKE EXECUTE ON FUNCTION public.guest_reservation_json(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_guest_reservation(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
	v_id uuid;
BEGIN
	IF p_token IS NULL OR length(p_token) < 32 THEN
		RETURN NULL;
	END IF;
	SELECT id INTO v_id FROM reservations WHERE guest_share_token = p_token;
	IF v_id IS NULL THEN
		RETURN NULL;
	END IF;
	RETURN guest_reservation_json(v_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.submit_guest_details(p_token text, p_details jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
	v_id uuid;
	v_adults integer;
	v_children integer;
	v_arrival time;
BEGIN
	IF p_token IS NULL OR length(p_token) < 32 THEN
		RAISE EXCEPTION 'Invalid link';
	END IF;
	SELECT id INTO v_id FROM reservations WHERE guest_share_token = p_token;
	IF v_id IS NULL THEN
		RAISE EXCEPTION 'Invalid link';
	END IF;

	IF COALESCE((p_details->>'accept_privacy')::boolean, false) IS NOT TRUE THEN
		RAISE EXCEPTION 'Please accept the privacy policy and booking guidelines';
	END IF;

	v_adults := NULLIF(p_details->>'adults', '')::integer;
	v_children := NULLIF(p_details->>'children', '')::integer;
	IF v_adults IS NOT NULL AND (v_adults < 1 OR v_adults > 30) THEN
		RAISE EXCEPTION 'Adults must be between 1 and 30';
	END IF;
	IF v_children IS NOT NULL AND (v_children < 0 OR v_children > 30) THEN
		RAISE EXCEPTION 'Children must be between 0 and 30';
	END IF;
	v_arrival := NULLIF(p_details->>'arrival_time', '')::time;

	UPDATE reservations SET
		guest_nationality = COALESCE(NULLIF(left(trim(p_details->>'guest_nationality'), 100), ''), guest_nationality),
		guest_passport_number = COALESCE(NULLIF(left(trim(p_details->>'guest_passport_number'), 50), ''), guest_passport_number),
		guest_id_number = COALESCE(NULLIF(left(trim(p_details->>'guest_id_number'), 50), ''), guest_id_number),
		guest_phone = COALESCE(NULLIF(left(trim(p_details->>'guest_phone'), 30), ''), guest_phone),
		guest_email = COALESCE(NULLIF(left(trim(p_details->>'guest_email'), 200), ''), guest_email),
		guest_address = COALESCE(NULLIF(left(trim(p_details->>'guest_address'), 500), ''), guest_address),
		adults = COALESCE(v_adults, adults),
		children = COALESCE(v_children, children),
		arrival_time = COALESCE(v_arrival, arrival_time),
		guest_privacy_accepted_at = COALESCE(guest_privacy_accepted_at, now()),
		updated_at = now()
	WHERE id = v_id;

	RETURN guest_reservation_json(v_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.set_guest_id_photos(p_token text, p_photos jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
	v_id uuid;
	v_photo jsonb;
BEGIN
	IF p_token IS NULL OR length(p_token) < 32 THEN
		RAISE EXCEPTION 'Invalid link';
	END IF;
	SELECT id INTO v_id FROM reservations WHERE guest_share_token = p_token;
	IF v_id IS NULL THEN
		RAISE EXCEPTION 'Invalid link';
	END IF;
	IF jsonb_typeof(p_photos) <> 'array' OR jsonb_array_length(p_photos) > 5 THEN
		RAISE EXCEPTION 'Invalid photos';
	END IF;
	FOR v_photo IN SELECT * FROM jsonb_array_elements(p_photos) LOOP
		IF (v_photo->>'filePath') IS NULL
			OR (v_photo->>'filePath') NOT LIKE 'guest-uploads/' || v_id::text || '/%' THEN
			RAISE EXCEPTION 'Invalid photo path';
		END IF;
	END LOOP;

	UPDATE reservations SET guest_id_photos = p_photos, updated_at = now() WHERE id = v_id;
	RETURN guest_reservation_json(v_id);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_guest_reservation(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.submit_guest_details(text, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.set_guest_id_photos(text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_guest_reservation(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_guest_details(text, jsonb) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_guest_id_photos(text, jsonb) TO anon, authenticated;
