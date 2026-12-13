-- ==========================================================================
-- Hotel Herencia — esquema de reservas
-- Idempotente: se puede ejecutar varias veces (npm run db:setup).
-- ==========================================================================

-- Tipos de habitación. El inventario de cada tipo es la cantidad de piezas
-- activas de ese tipo (tabla rooms). max_guests: personas por habitación.
CREATE TABLE IF NOT EXISTS room_types (
  slug        text PRIMARY KEY,
  name        text NOT NULL,
  max_guests  integer NOT NULL CHECK (max_guests BETWEEN 1 AND 10),
  sort        integer NOT NULL DEFAULT 0
);

-- Migración: antes el inventario era un número por tipo (total_rooms).
ALTER TABLE room_types DROP COLUMN IF EXISTS total_rooms;

-- El orden (sort) lo define este archivo, también en bases existentes.
-- Nombre y capacidad de un tipo que ya existe no se tocan (la capacidad se
-- ajusta en el panel).
INSERT INTO room_types (slug, name, max_guests, sort) VALUES
  ('single',           'Habitación Single',               1, 1),
  ('doble',            'Habitación Doble',                2, 2),
  ('matrimonial',      'Habitación Matrimonial',          2, 3),
  ('matrimonial-plus', 'Habitación Matrimonial + 1 cama', 3, 4),
  ('triple',           'Habitación Triple',               3, 5)
ON CONFLICT (slug) DO UPDATE SET sort = EXCLUDED.sort;

-- Reservas. Una reserva tiene fechas y datos del huésped;
-- sus habitaciones están en booking_items.
CREATE TABLE IF NOT EXISTS bookings (
  id           bigserial PRIMARY KEY,
  code         text NOT NULL UNIQUE,
  check_in     date NOT NULL,
  check_out    date NOT NULL,
  guests       integer NOT NULL CHECK (guests >= 1),
  full_name    text NOT NULL,
  rut          text NOT NULL,            -- normalizado: sin puntos ni guion, K mayúscula (12345678K)
  email        text NOT NULL,            -- en minúsculas
  phone        text NOT NULL,
  notes        text,
  status       text NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'cancelled')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  cancelled_at timestamptz,
  CHECK (check_out > check_in)
);

CREATE INDEX IF NOT EXISTS bookings_rut_active_idx   ON bookings (rut)   WHERE status = 'confirmed';
CREATE INDEX IF NOT EXISTS bookings_email_active_idx ON bookings (email) WHERE status = 'confirmed';
CREATE INDEX IF NOT EXISTS bookings_dates_active_idx ON bookings (check_in, check_out) WHERE status = 'confirmed';

-- Nombres completos de los acompañantes (huéspedes 2…N, en orden); el titular
-- (full_name) es el huésped 1. Las reservas anteriores quedan con la lista vacía.
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS companions text[] NOT NULL DEFAULT '{}';
ALTER TABLE bookings DROP CONSTRAINT IF EXISTS bookings_companions_check;
ALTER TABLE bookings ADD CONSTRAINT bookings_companions_check CHECK (cardinality(companions) < guests);

CREATE TABLE IF NOT EXISTS booking_items (
  booking_id bigint  NOT NULL REFERENCES bookings (id) ON DELETE CASCADE,
  room_type  text    NOT NULL REFERENCES room_types (slug),
  quantity   integer NOT NULL CHECK (quantity BETWEEN 1 AND 2),
  PRIMARY KEY (booking_id, room_type)
);

-- Bloqueos manuales: habitaciones vendidas por otros canales
-- (Booking.com, teléfono, mantención). Ocupan las noches [start_date, end_date).
CREATE TABLE IF NOT EXISTS blocks (
  id         bigserial PRIMARY KEY,
  room_type  text    NOT NULL REFERENCES room_types (slug),
  start_date date    NOT NULL,
  end_date   date    NOT NULL,
  quantity   integer NOT NULL CHECK (quantity >= 1),
  note       text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date > start_date)
);

CREATE INDEX IF NOT EXISTS blocks_dates_idx ON blocks (room_type, start_date, end_date);

-- Llegada registrada por recepción: con ella el huésped está "En estadía" en el
-- mapa; NULL: todavía no llega ("Confirmada"). Es de la reserva completa, no de
-- cada pieza, así se conserva al cambiar al huésped de pieza.
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS arrived_at timestamptz;
ALTER TABLE blocks   ADD COLUMN IF NOT EXISTS arrived_at timestamptz;

-- Canal de venta de cada bloqueo ("reserva por otro canal" en el panel).
-- La lista debe coincidir con CHANNELS en server/lib/channels.js.
-- Migración: las filas anteriores toman el canal que se deduce de su nota.
ALTER TABLE blocks ADD COLUMN IF NOT EXISTS channel text;
UPDATE blocks SET channel = CASE
    WHEN note ILIKE '%booking%' THEN 'booking'
    WHEN note ILIKE '%airbnb%' THEN 'airbnb'
    WHEN note ILIKE '%tel_fono%' THEN 'telefono'
    ELSE 'otro'
  END
WHERE channel IS NULL;
ALTER TABLE blocks ALTER COLUMN channel SET NOT NULL;
ALTER TABLE blocks DROP CONSTRAINT IF EXISTS blocks_channel_check;
ALTER TABLE blocks ADD CONSTRAINT blocks_channel_check CHECK (channel IN ('booking', 'airbnb', 'telefono', 'fisico', 'otro'));

-- Piezas físicas (número y tipo). active = false: fuera de servicio.
CREATE TABLE IF NOT EXISTS rooms (
  id         bigserial PRIMARY KEY,
  number     text    NOT NULL UNIQUE CHECK (length(number) BETWEEN 1 AND 10),
  room_type  text    NOT NULL REFERENCES room_types (slug),
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS rooms_type_active_idx ON rooms (room_type) WHERE active;

-- Qué pieza ocupa cada reserva o bloqueo. La asigna recepción desde el panel
-- (nunca al reservar). Cancelar una reserva o borrar un bloqueo la libera.
CREATE TABLE IF NOT EXISTS room_assignments (
  id         bigserial PRIMARY KEY,
  room_id    bigint NOT NULL REFERENCES rooms (id) ON DELETE RESTRICT,
  booking_id bigint REFERENCES bookings (id) ON DELETE CASCADE,
  block_id   bigint REFERENCES blocks (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((booking_id IS NULL) <> (block_id IS NULL)),
  UNIQUE (room_id, booking_id),
  UNIQUE (room_id, block_id)
);

CREATE INDEX IF NOT EXISTS room_assignments_room_idx    ON room_assignments (room_id);
CREATE INDEX IF NOT EXISTS room_assignments_booking_idx ON room_assignments (booking_id);
CREATE INDEX IF NOT EXISTS room_assignments_block_idx   ON room_assignments (block_id);

-- Listado PROVISIONAL de las 17 piezas (solo si todavía no hay ninguna).
-- Corrige números y tipos en el panel (/admin/habitaciones). En una base que
-- ya tiene piezas, el tipo Triple se agrega sin piezas: recepción cambia el
-- tipo de las piezas triples desde el panel. El tipo Matrimonial + 1 cama
-- nunca recibe piezas aquí: recepción le asigna las suyas desde el panel.
INSERT INTO rooms (number, room_type)
SELECT v.number, v.room_type
FROM (VALUES
  ('101', 'single'), ('102', 'single'), ('103', 'single'), ('104', 'single'), ('105', 'single'),
  ('106', 'doble'), ('107', 'doble'), ('108', 'doble'), ('109', 'doble'), ('110', 'doble'), ('111', 'doble'),
  ('112', 'matrimonial'), ('113', 'matrimonial'), ('114', 'matrimonial'),
  ('115', 'triple'), ('116', 'triple'), ('117', 'triple')
) AS v (number, room_type)
WHERE NOT EXISTS (SELECT 1 FROM rooms);

-- Libro de novedades: una novedad general por turno, escrita al terminarlo
-- con todo lo ocurrido en un solo texto. Como un libro: no se edita ni se
-- borra (lo impide el trigger de más abajo, no solo el panel).
CREATE TABLE IF NOT EXISTS shift_reports (
  id         bigserial PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Día en que empieza el turno: la Noche (23:00–07:00) es del día en que empieza.
  shift_date date NOT NULL,
  shift      text NOT NULL CHECK (shift IN ('manana', 'tarde', 'noche')),
  author     text NOT NULL CHECK (length(author) BETWEEN 1 AND 60),
  body       text NOT NULL CHECK (length(body) BETWEEN 1 AND 10000),
  UNIQUE (shift_date, shift)
);

-- Para una corrección excepcional hay que desactivar el trigger a mano.
CREATE OR REPLACE FUNCTION shift_reports_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'El libro de novedades no permite editar ni borrar una novedad general.';
END $$;

DROP TRIGGER IF EXISTS shift_reports_guard ON shift_reports;
CREATE TRIGGER shift_reports_guard BEFORE UPDATE OR DELETE ON shift_reports
  FOR EACH ROW EXECUTE FUNCTION shift_reports_guard();

-- Migración: las novedades sueltas (logbook_entries) se reemplazaron por la
-- novedad general del turno. La tabla se elimina solo si está vacía: si tuviera
-- algo anotado se conserva, porque un libro de novedades no se borra.
DO $$
BEGIN
  IF to_regclass('logbook_entries') IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM logbook_entries) THEN
      DROP TABLE logbook_entries;
      DROP FUNCTION IF EXISTS logbook_entries_guard();
    END IF;
  END IF;
END $$;
