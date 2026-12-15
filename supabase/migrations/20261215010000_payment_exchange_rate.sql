-- Airbnb pays out in USD at its own exchange rate, while the booking value is in LKR.
-- With only the fixed location rate (LKR 300 = USD 1) a real payout never settles the
-- booking, so payments were being recorded at LKR/300 instead of the real USD received.
-- exchange_rate = units of the reservation currency per 1 unit of the payment currency
-- for this payment. NULL keeps the old behaviour (location rate from currency_rates).
ALTER TABLE public.payments ADD COLUMN IF NOT EXISTS exchange_rate numeric(18, 6);

ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS payments_exchange_rate_positive;
ALTER TABLE public.payments
	ADD CONSTRAINT payments_exchange_rate_positive CHECK (exchange_rate IS NULL OR exchange_rate > 0);

COMMENT ON COLUMN public.payments.exchange_rate IS
	'Reservation-currency units per 1 payment-currency unit for this payment (e.g. LKR per USD of an Airbnb payout). NULL = use currency_rates.';

CREATE OR REPLACE FUNCTION public.update_reservation_payment_status_from_payments()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
    reservation_record RECORD;
    total_payments DECIMAL := 0;
    paid_income DECIMAL := 0;
    pending_income DECIMAL := 0;
    total_paid DECIMAL := 0;
    new_balance DECIMAL := 0;
    payment_record RECORD;
    income_record RECORD;
    target_currency TEXT;
    target_reservation_id UUID;
    has_completion_payment BOOLEAN := FALSE;
BEGIN
    IF TG_TABLE_NAME = 'payments' THEN
        target_reservation_id := COALESCE(NEW.reservation_id, OLD.reservation_id);
    ELSIF TG_TABLE_NAME = 'income' THEN
        target_reservation_id := COALESCE(NEW.booking_id, OLD.booking_id);
    ELSE
        RETURN COALESCE(NEW, OLD);
    END IF;

    SELECT * INTO reservation_record
    FROM reservations
    WHERE id = target_reservation_id;

    IF reservation_record.id IS NULL THEN
        RETURN COALESCE(NEW, OLD);
    END IF;

    target_currency := reservation_record.currency::text;

    total_payments := 0;
    FOR payment_record IN
        SELECT amount, currency::text as currency_code, payment_type, exchange_rate
        FROM payments
        WHERE reservation_id = reservation_record.id
    LOOP
        IF payment_record.currency_code IS DISTINCT FROM target_currency
           AND payment_record.exchange_rate IS NOT NULL THEN
            total_payments := total_payments + ROUND(payment_record.amount * payment_record.exchange_rate, 2);
        ELSE
            total_payments := total_payments + convert_currency(
                payment_record.amount,
                payment_record.currency_code,
                target_currency,
                reservation_record.tenant_id,
                reservation_record.location_id
            );
        END IF;

        IF payment_record.payment_type = 'Payment Type' OR payment_record.payment_type = 'full_payment' THEN
            has_completion_payment := TRUE;
        END IF;
    END LOOP;

    paid_income := 0;
    FOR income_record IN
        SELECT amount, currency::text as currency_code
        FROM income
        WHERE booking_id = reservation_record.id
          AND additional_service_id IS NOT NULL
          AND payment_method IS NOT NULL
          AND payment_method != ''
          AND payment_method != 'pending'
    LOOP
        paid_income := paid_income + convert_currency(
            income_record.amount,
            income_record.currency_code,
            target_currency,
            reservation_record.tenant_id,
            reservation_record.location_id
        );
    END LOOP;

    pending_income := 0;
    FOR income_record IN
        SELECT amount, currency::text as currency_code
        FROM income
        WHERE booking_id = reservation_record.id
          AND (payment_method = 'pending' OR payment_method = '' OR payment_method IS NULL)
    LOOP
        pending_income := pending_income + convert_currency(
            income_record.amount,
            income_record.currency_code,
            target_currency,
            reservation_record.tenant_id,
            reservation_record.location_id
        );
    END LOOP;

    total_paid := total_payments + paid_income;
    new_balance := (reservation_record.total_amount + pending_income) - total_paid;
    new_balance := ROUND(new_balance, 2);

    IF ABS(new_balance) <= 0.10 THEN
        new_balance := 0;
    END IF;

    UPDATE reservations SET
        paid_amount = ROUND(total_paid, 2),
        balance_amount = new_balance,
        status = CASE
            WHEN new_balance <= 0.01 AND has_completion_payment THEN 'checked_out'::reservation_status
            WHEN new_balance <= 0.01 THEN
                CASE
                    WHEN reservation_record.status = 'tentative'::reservation_status THEN 'confirmed'::reservation_status
                    ELSE reservation_record.status
                END
            ELSE reservation_record.status
        END,
        updated_at = NOW()
    WHERE id = reservation_record.id;

    RETURN COALESCE(NEW, OLD);
END;
$function$;
