BEGIN;
CREATE SCHEMA IF NOT EXISTS home_farm;
DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['users','farms','plots','plans','orders','payment_attempts','contracts'] LOOP
    EXECUTE format('CREATE TABLE IF NOT EXISTS home_farm.%I (
      id text PRIMARY KEY,
      payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = ''object'' AND payload ? ''id'' AND payload->>''id'' = id)
    )', table_name);
  END LOOP;
END $$;
CREATE TABLE IF NOT EXISTS home_farm.platform_records (
  collection text NOT NULL,
  id text NOT NULL,
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND payload ? 'id' AND payload->>'id' = id),
  PRIMARY KEY (collection, id)
);
CREATE TABLE IF NOT EXISTS home_farm.reservations (
  order_id text PRIMARY KEY REFERENCES home_farm.orders(id),
  plot_id text NOT NULL REFERENCES home_farm.plots(id),
  expires_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('HELD','RELEASED','CONSUMED'))
);
CREATE UNIQUE INDEX IF NOT EXISTS one_held_reservation_per_plot
  ON home_farm.reservations (plot_id) WHERE status = 'HELD';
CREATE INDEX IF NOT EXISTS reservations_expiry
  ON home_farm.reservations (expires_at) WHERE status = 'HELD';
CREATE UNIQUE INDEX IF NOT EXISTS one_successful_payment_per_order
  ON home_farm.payment_attempts ((payload->>'orderId')) WHERE payload->>'status' = 'SUCCEEDED';

CREATE OR REPLACE FUNCTION home_farm.sync_reservation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF jsonb_typeof(NEW.payload->'paymentExpiresAt') = 'number' THEN
    INSERT INTO home_farm.reservations (order_id, plot_id, expires_at, status)
    VALUES (NEW.id, NEW.payload->>'plotId',
      to_timestamp((NEW.payload->>'paymentExpiresAt')::double precision / 1000),
      CASE NEW.payload->>'status'
        WHEN 'PENDING_PAYMENT' THEN 'HELD'
        WHEN 'EXPIRED' THEN 'RELEASED'
        WHEN 'CANCELLED' THEN 'RELEASED'
        ELSE 'CONSUMED' END)
    ON CONFLICT (order_id) DO UPDATE SET
      plot_id = EXCLUDED.plot_id, expires_at = EXCLUDED.expires_at, status = EXCLUDED.status;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS sync_reservation ON home_farm.orders;
CREATE TRIGGER sync_reservation AFTER INSERT OR UPDATE ON home_farm.orders
  FOR EACH ROW EXECUTE FUNCTION home_farm.sync_reservation();
COMMIT;
