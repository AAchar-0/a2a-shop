-- Safe to run on every start: everything uses IF NOT EXISTS.
CREATE TABLE IF NOT EXISTS users (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind          text NOT NULL CHECK (kind IN ('client','staff')),
  role          text NOT NULL CHECK (role IN ('client','admin','owner')),
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('pending','active','suspended','removed')),
  email         text NOT NULL,
  name          text NOT NULL,
  password_hash text NOT NULL,
  email_verified_at timestamptz,
  totp_secret   text,                       -- encrypted with APP_KEY
  totp_enabled  boolean NOT NULL DEFAULT false,
  totp_last_step bigint NOT NULL DEFAULT 0, -- stops the same 6-digit code being used twice
  avatar        bytea,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'client') = (role = 'client'))
);
CREATE UNIQUE INDEX IF NOT EXISTS users_email_kind ON users (lower(email), kind);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash  text PRIMARY KEY,             -- only a hash: a stolen database cannot be used to log in
  user_id     bigint NOT NULL REFERENCES users ON DELETE CASCADE,
  mfa_pending boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  last_seen   timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);

CREATE TABLE IF NOT EXISTS recovery_codes (
  user_id bigint NOT NULL REFERENCES users ON DELETE CASCADE,
  code_hash text NOT NULL,
  PRIMARY KEY (user_id, code_hash)
);

CREATE TABLE IF NOT EXISTS email_tokens (
  token_hash text PRIMARY KEY,
  user_id    bigint NOT NULL REFERENCES users ON DELETE CASCADE,
  purpose    text NOT NULL CHECK (purpose IN ('reset','verify')),
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS rate_limits (
  key          text PRIMARY KEY,
  hits         int NOT NULL,
  window_ends  timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS categories (
  id   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS categories_name ON categories (lower(name));

CREATE TABLE IF NOT EXISTS items (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  category_id bigint NOT NULL REFERENCES categories,
  title       text NOT NULL,
  description text NOT NULL,
  keywords    text NOT NULL DEFAULT '',
  price_kes   int  NOT NULL CHECK (price_kes BETWEEN 1 AND 250000),
  stock       int  NOT NULL DEFAULT 1 CHECK (stock >= 0),
  reserved    int  NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  status      text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','removed')),
  sold_out_at timestamptz,
  version     int  NOT NULL DEFAULT 1,       -- two admins cannot silently overwrite each other
  created_by  bigint REFERENCES users,
  created_at  timestamptz NOT NULL DEFAULT now(),
  search      tsvector GENERATED ALWAYS AS (
                setweight(to_tsvector('english', title), 'A') ||
                setweight(to_tsvector('english', keywords), 'B') ||
                setweight(to_tsvector('english', description), 'C')) STORED,
  CHECK (reserved <= stock)                  -- the database itself refuses overselling
);
-- Optional button an admin can add to an item (for example "View live website"). Added only when missing, so
-- shops that already have data are upgraded on the next start, and later starts do not lock the table.
-- The link must be a web, email or phone address.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = current_schema() AND table_name = 'items' AND column_name = 'action_url') THEN
    ALTER TABLE items ADD COLUMN action_label text NOT NULL DEFAULT '' CHECK (char_length(action_label) <= 40);
    ALTER TABLE items ADD COLUMN action_url text NOT NULL DEFAULT ''
      CHECK (char_length(action_url) <= 500 AND (action_url = '' OR action_url ~* '^(https?://|mailto:|tel:)'));
  END IF;
END $$;
-- View only mode: an admin who can look at everything but cannot publish or change the live shop.
-- "pending" holds changes such an admin saved, until someone who may publish saves the item. Customers never see it.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = current_schema() AND table_name = 'users' AND column_name = 'view_only') THEN
    ALTER TABLE users ADD COLUMN view_only boolean NOT NULL DEFAULT false;
    ALTER TABLE items ADD COLUMN pending jsonb;
  END IF;
END $$;
-- Prices set in US dollars or pounds. price_kes is always what M-Pesa charges; for these items it follows the rate.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = current_schema() AND table_name = 'items' AND column_name = 'price_currency') THEN
    ALTER TABLE items ADD COLUMN price_currency text NOT NULL DEFAULT 'KES' CHECK (price_currency IN ('KES','USD','GBP'));
    ALTER TABLE items ADD COLUMN price_amount numeric(12,2) CHECK (price_amount > 0);
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS fx_rates (
  code       text PRIMARY KEY CHECK (code IN ('USD','GBP')),
  kes        numeric(14,6) NOT NULL CHECK (kes > 0),   -- how many shillings one unit is worth
  fetched_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS items_search ON items USING gin (search);
CREATE INDEX IF NOT EXISTS items_public ON items (id DESC) WHERE status = 'published';
CREATE INDEX IF NOT EXISTS items_price  ON items (price_kes, id) WHERE status = 'published';
CREATE INDEX IF NOT EXISTS items_cat    ON items (category_id, id DESC) WHERE status = 'published';

CREATE TABLE IF NOT EXISTS item_images (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  item_id     bigint NOT NULL REFERENCES items ON DELETE CASCADE,
  description text NOT NULL DEFAULT '',
  full_img    bytea NOT NULL,
  thumb_img   bytea NOT NULL,
  blur_img    bytea NOT NULL
);
CREATE INDEX IF NOT EXISTS item_images_item ON item_images (item_id, id);

CREATE TABLE IF NOT EXISTS orders (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ref          text NOT NULL UNIQUE,
  user_id      bigint NOT NULL REFERENCES users,
  item_id      bigint NOT NULL REFERENCES items,
  amount_kes   int NOT NULL,
  phone        text NOT NULL,
  delivery     text NOT NULL DEFAULT '',
  status       text NOT NULL CHECK (status IN ('pending','paid','failed','review','refund_due','refunded')),
  holds_stock  boolean NOT NULL DEFAULT true, -- is one unit reserved for this order right now?
  checkout_id  text UNIQUE,
  receipt      text UNIQUE,
  note         text NOT NULL DEFAULT '',
  fulfilled_at timestamptz,
  checked_at   timestamptz NOT NULL DEFAULT now(),
  created_at   timestamptz NOT NULL DEFAULT now(),
  paid_at      timestamptz
);
CREATE INDEX IF NOT EXISTS orders_user ON orders (user_id, id DESC);
CREATE INDEX IF NOT EXISTS orders_pending ON orders (checked_at) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS threads (
  client_id      bigint PRIMARY KEY REFERENCES users ON DELETE CASCADE,
  last_id        bigint NOT NULL DEFAULT 0,
  client_read_id bigint NOT NULL DEFAULT 0,
  staff_read_id  bigint NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS threads_recent ON threads (last_id DESC);

CREATE TABLE IF NOT EXISTS messages (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  client_id  bigint NOT NULL REFERENCES users ON DELETE CASCADE,
  sender_id  bigint REFERENCES users,        -- NULL = automatic shop message
  from_staff boolean NOT NULL,
  item_id    bigint REFERENCES items,
  body       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS messages_thread ON messages (client_id, id DESC);

CREATE TABLE IF NOT EXISTS audit_log (
  id       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id bigint,
  action   text NOT NULL,
  target   text NOT NULL DEFAULT '',
  ip       text NOT NULL DEFAULT '',
  at       timestamptz NOT NULL DEFAULT now()
);

-- Chats take turns among the publishing admins who are online. needs_reply stays on until an admin answers.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = current_schema() AND table_name = 'threads' AND column_name = 'needs_reply') THEN
    ALTER TABLE users ADD COLUMN seen_at timestamptz;   -- last sign of life of an admin's open page
    ALTER TABLE users ADD COLUMN turn_at timestamptz;   -- when this admin was last given a chat
    ALTER TABLE threads ADD COLUMN assigned_to bigint REFERENCES users;
    ALTER TABLE threads ADD COLUMN needs_reply boolean NOT NULL DEFAULT false;
    -- Chats already waiting for an answer when the shop is upgraded.
    UPDATE threads t SET needs_reply = true FROM messages m WHERE m.id = t.last_id AND (NOT m.from_staff OR m.sender_id IS NULL);
  END IF;
END $$;
-- Private reminders from the main admin to an admin. Customers never see them.
CREATE TABLE IF NOT EXISTS staff_notes (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  to_user    bigint NOT NULL REFERENCES users ON DELETE CASCADE,
  client_id  bigint NOT NULL REFERENCES users ON DELETE CASCADE,
  body       text NOT NULL,
  read_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS staff_notes_unread ON staff_notes (to_user, id) WHERE read_at IS NULL;

-- Admin roles, item delivery mode, delivery location, shopping cart and performance records.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = current_schema() AND table_name = 'users' AND column_name = 'roles') THEN
    -- An empty list means every role.
    ALTER TABLE users ADD COLUMN roles text[] NOT NULL DEFAULT '{}' CHECK (roles <@ ARRAY['items','chats','delivery','payments']);
    ALTER TABLE items ADD COLUMN delivery_mode text NOT NULL DEFAULT 'physical' CHECK (delivery_mode IN ('physical','online'));
    ALTER TABLE orders ADD COLUMN delivery_mode text NOT NULL DEFAULT 'physical' CHECK (delivery_mode IN ('physical','online'));
    ALTER TABLE orders ADD COLUMN lat double precision CHECK (lat BETWEEN -90 AND 90);
    ALTER TABLE orders ADD COLUMN lon double precision CHECK (lon BETWEEN -180 AND 180);
    ALTER TABLE threads ADD COLUMN waiting_since timestamptz;   -- when the customer started waiting
    UPDATE threads t SET waiting_since = m.created_at FROM messages m WHERE m.id = t.last_id AND t.needs_reply;
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS cart_items (
  user_id  bigint NOT NULL REFERENCES users ON DELETE CASCADE,
  item_id  bigint NOT NULL REFERENCES items ON DELETE CASCADE,
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, item_id)
);
-- Time each admin had the admin page open, per day (Nairobi time).
CREATE TABLE IF NOT EXISTS admin_time (
  user_id bigint NOT NULL REFERENCES users ON DELETE CASCADE,
  day     date NOT NULL,
  seconds int NOT NULL,
  PRIMARY KEY (user_id, day)
);
-- 'answered': an admin ended a customer's wait. 'missed': a waiting chat was passed on from them unanswered.
CREATE TABLE IF NOT EXISTS chat_events (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  admin_id  bigint NOT NULL REFERENCES users ON DELETE CASCADE,
  client_id bigint NOT NULL REFERENCES users ON DELETE CASCADE,
  kind      text NOT NULL CHECK (kind IN ('answered','missed')),
  seconds   int NOT NULL,
  at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_events_admin ON chat_events (admin_id, at);
CREATE INDEX IF NOT EXISTS audit_actor ON audit_log (actor_id, at);
-- Performance figures the main admin chose to publish. Each admin sees only their own row.
CREATE TABLE IF NOT EXISTS performance_reports (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  days         int NOT NULL,
  data         jsonb NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now()
);
-- Several cart items paid with one M-Pesa prompt: their orders share a batch_ref. The first order of the group
-- carries the payment. Added only when missing, so existing shops are upgraded on the next start.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = current_schema() AND table_name = 'orders' AND column_name = 'batch_ref') THEN
    ALTER TABLE orders ADD COLUMN batch_ref text;
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS orders_batch ON orders (batch_ref) WHERE batch_ref IS NOT NULL;

-- Deliveries. A supervisor or a deliverer has that one group only (never mixed with other roles).
-- Orders admins can be given sectors (item categories); empty means every sector.
-- dispatch: none (not delivered by us) > new (waiting for the admin) > ready (waiting for a deliverer)
--           > assigned (a deliverer took it; the admin enters the code) > out (left the shop) > delivered.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = current_schema() AND table_name = 'orders' AND column_name = 'dispatch') THEN
    ALTER TABLE users DROP CONSTRAINT IF EXISTS users_roles_check;
    ALTER TABLE users ADD CONSTRAINT users_roles_check CHECK (roles <@ ARRAY['items','chats','delivery','payments','supervisor','deliverer']
      AND (NOT roles && ARRAY['supervisor','deliverer'] OR cardinality(roles) = 1));
    ALTER TABLE users ADD COLUMN sectors bigint[] NOT NULL DEFAULT '{}';
    ALTER TABLE users ADD COLUMN lat double precision CHECK (lat BETWEEN -90 AND 90);
    ALTER TABLE users ADD COLUMN lon double precision CHECK (lon BETWEEN -180 AND 180);
    ALTER TABLE users ADD COLUMN located_at timestamptz;
    ALTER TABLE orders ADD COLUMN dispatch text NOT NULL DEFAULT 'none' CHECK (dispatch IN ('none','new','ready','assigned','out','delivered'));
    ALTER TABLE orders ADD COLUMN handler_id bigint REFERENCES users;
    ALTER TABLE orders ADD COLUMN deliverer_id bigint REFERENCES users;
    ALTER TABLE orders ADD COLUMN code_nonce text;
    ALTER TABLE orders ADD COLUMN code_tries int NOT NULL DEFAULT 0;
    ALTER TABLE orders ADD COLUMN ready_at timestamptz;
    ALTER TABLE orders ADD COLUMN assigned_at timestamptz;
    ALTER TABLE orders ADD COLUMN left_at timestamptz;
    ALTER TABLE orders ADD COLUMN delivered_at timestamptz;
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS orders_dispatch ON orders (dispatch) WHERE dispatch NOT IN ('none','delivered');
CREATE TABLE IF NOT EXISTS notifications (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    bigint NOT NULL REFERENCES users ON DELETE CASCADE,
  title      text NOT NULL,
  body       text NOT NULL DEFAULT '',
  link       text NOT NULL DEFAULT '',
  read_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notifications_user ON notifications (user_id, id DESC);
-- The chat between a customer and the deliverer carrying their order.
CREATE TABLE IF NOT EXISTS order_messages (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id   bigint NOT NULL REFERENCES orders ON DELETE CASCADE,
  sender_id  bigint NOT NULL REFERENCES users,
  body       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS order_messages_order ON order_messages (order_id, id);

-- Offers: a percentage off for customers in a price group (admins, supervisors or deliverers), optionally for one
-- category, for the first N orders each person makes. The main admin links a customer account to a group.
CREATE TABLE IF NOT EXISTS offers (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  price_group text NOT NULL CHECK (price_group IN ('admin','supervisor','deliverer')),
  category_id bigint REFERENCES categories ON DELETE CASCADE,
  percent     int NOT NULL CHECK (percent BETWEEN 1 AND 90),
  max_orders  int NOT NULL CHECK (max_orders BETWEEN 1 AND 100),
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = current_schema() AND table_name = 'orders' AND column_name = 'offer_id') THEN
    ALTER TABLE users ADD COLUMN price_group text CHECK (price_group IN ('admin','supervisor','deliverer'));
    ALTER TABLE orders ADD COLUMN offer_id bigint REFERENCES offers ON DELETE SET NULL;
    ALTER TABLE orders ADD COLUMN list_kes int;
  END IF;
END $$;
-- Delivery confirmation: the deliverer taps "I have arrived", the customer gets a code, the deliverer types it in.
-- The code is worked out from deliver_nonce (never stored). phone is the deliverer's number shown to the customer.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = current_schema() AND table_name = 'orders' AND column_name = 'arrived_at') THEN
    ALTER TABLE orders ADD COLUMN arrived_at timestamptz;
    ALTER TABLE orders ADD COLUMN deliver_nonce text;
    ALTER TABLE orders ADD COLUMN deliver_tries int NOT NULL DEFAULT 0;
    ALTER TABLE users ADD COLUMN contact_phone text;
  END IF;
END $$;
-- A customer's optional saved address (values only), used to fill in the delivery details at checkout.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = current_schema() AND table_name = 'users' AND column_name = 'addr_country') THEN
    ALTER TABLE users ADD COLUMN addr_country text NOT NULL DEFAULT '';
    ALTER TABLE users ADD COLUMN addr_county text NOT NULL DEFAULT '';
    ALTER TABLE users ADD COLUMN addr_town text NOT NULL DEFAULT '';
    ALTER TABLE users ADD COLUMN addr_street text NOT NULL DEFAULT '';
    ALTER TABLE users ADD COLUMN addr_house text NOT NULL DEFAULT '';
  END IF;
END $$;
-- Reviews: one per delivered order. rating has one decimal (4.8), from 0.5 to 5.
-- An admin can hide the stars on a product (hide_rating).
CREATE TABLE IF NOT EXISTS reviews (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  item_id    bigint NOT NULL REFERENCES items,
  order_id   bigint NOT NULL UNIQUE REFERENCES orders,
  user_id    bigint NOT NULL REFERENCES users,
  rating     numeric(2,1) NOT NULL CHECK (rating BETWEEN 0.5 AND 5),
  body       text NOT NULL DEFAULT '' CHECK (length(body) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS reviews_item ON reviews (item_id);
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = current_schema() AND table_name = 'items' AND column_name = 'hide_rating') THEN
    ALTER TABLE items ADD COLUMN hide_rating boolean NOT NULL DEFAULT false;
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS items_product ON items (category_id, lower(title));
-- Voice calls between a customer and the deliverer carrying their order. These rows are only the set-up messages
-- (WebRTC offer, answer and network candidates). The voice itself never passes through the server. Old rows are swept.
CREATE TABLE IF NOT EXISTS call_signals (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id   bigint NOT NULL REFERENCES orders ON DELETE CASCADE,
  from_user  bigint NOT NULL REFERENCES users ON DELETE CASCADE,
  to_user    bigint NOT NULL REFERENCES users ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('offer', 'answer', 'ice', 'hangup')),
  payload    text NOT NULL CHECK (length(payload) <= 8000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS call_signals_to ON call_signals (to_user, id);
-- Calls between staff belong to no order.
ALTER TABLE call_signals ALTER COLUMN order_id DROP NOT NULL;
-- Item deals: one supervisor-made price cut per item, either a percentage or a fixed amount of money off.
CREATE TABLE IF NOT EXISTS item_deals (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  item_id    bigint NOT NULL UNIQUE REFERENCES items ON DELETE CASCADE,
  percent    int CHECK (percent BETWEEN 1 AND 90),
  off_kes    int CHECK (off_kes > 0),
  active     boolean NOT NULL DEFAULT true,
  created_by bigint REFERENCES users ON DELETE SET NULL,
  updated_by bigint REFERENCES users ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((percent IS NULL) <> (off_kes IS NULL))
);
CREATE INDEX IF NOT EXISTS orders_offer ON orders (user_id, offer_id) WHERE offer_id IS NOT NULL;

-- The link with the inventory API: an item's SKU, the queue of sales still to be sent, and where the "what changed" reading stopped.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'items' AND column_name = 'sku') THEN
    ALTER TABLE items ADD COLUMN sku text;
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS items_sku ON items (sku) WHERE sku IS NOT NULL;
CREATE TABLE IF NOT EXISTS inventory_outbox (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reference   text NOT NULL UNIQUE,            -- sent to the inventory so a repeat is applied only once
  sku         text NOT NULL,
  quantity    int  NOT NULL CHECK (quantity > 0),
  tries       int  NOT NULL DEFAULT 0,
  next_try_at timestamptz NOT NULL DEFAULT now(),
  last_error  text,
  done_at     timestamptz,
  failed_at   timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inventory_outbox_due ON inventory_outbox (next_try_at) WHERE done_at IS NULL AND failed_at IS NULL;
CREATE INDEX IF NOT EXISTS inventory_outbox_sku ON inventory_outbox (sku) WHERE done_at IS NULL AND failed_at IS NULL;
-- OUT = a sale; IN = stock put back after a refund.
ALTER TABLE inventory_outbox ADD COLUMN IF NOT EXISTS type text NOT NULL DEFAULT 'OUT';
DO $$ BEGIN ALTER TABLE inventory_outbox ADD CONSTRAINT inventory_outbox_type_check CHECK (type IN ('OUT','IN')); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE TABLE IF NOT EXISTS inventory_sync (key text PRIMARY KEY, value text NOT NULL);
-- The Paystack payment page of an unpaid order, so a customer who closed it can carry on.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS pay_url text;
