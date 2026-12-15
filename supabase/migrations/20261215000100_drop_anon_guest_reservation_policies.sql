-- Apply AFTER the frontend that uses get_guest_reservation / submit_guest_details /
-- set_guest_id_photos is deployed. These policies let anyone with the public anon key
-- read and update every reservation that has a guest share token.
DROP POLICY IF EXISTS anon_read_by_guest_share_token ON public.reservations;
DROP POLICY IF EXISTS anon_update_privacy_by_guest_share_token ON public.reservations;
