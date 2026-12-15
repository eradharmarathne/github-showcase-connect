-- clear_location_bookings is SECURITY DEFINER and was executable by PUBLIC/anon,
-- letting anyone with the public anon key wipe a location's bookings via PostgREST.
-- Only the clear-bookings Edge Function (service_role, after its own owner/admin check)
-- may call it.
REVOKE EXECUTE ON FUNCTION public.clear_location_bookings(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.clear_location_bookings(uuid) FROM anon;
REVOKE EXECUTE ON FUNCTION public.clear_location_bookings(uuid) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.clear_location_bookings(uuid) TO service_role;
