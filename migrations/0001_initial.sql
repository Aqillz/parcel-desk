CREATE TABLE workspaces (
  id TEXT PRIMARY KEY,
  expires_at INTEGER
);
CREATE INDEX workspaces_expiration ON workspaces(expires_at);
INSERT INTO workspaces (id) VALUES ('live');

CREATE TABLE customers (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  key_hash TEXT UNIQUE,
  points INTEGER NOT NULL DEFAULT 0 CHECK (points >= 0),
  PRIMARY KEY (workspace_id, id)
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  customer_id TEXT,
  role TEXT NOT NULL CHECK (role IN ('customer', 'staff')),
  expires_at INTEGER NOT NULL,
  CHECK ((role = 'customer') = (customer_id IS NOT NULL)),
  FOREIGN KEY (workspace_id, customer_id) REFERENCES customers(workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX sessions_expiration ON sessions(expires_at);
CREATE INDEX sessions_workspace ON sessions(workspace_id, customer_id);

CREATE TABLE parcels (
  workspace_id TEXT NOT NULL,
  id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  tracking TEXT NOT NULL,
  courier TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'requested', 'collected')),
  arrived_at INTEGER NOT NULL,
  collected_at INTEGER,
  fee_cents INTEGER NOT NULL DEFAULT 100 CHECK (fee_cents >= 0),
  points_awarded INTEGER NOT NULL DEFAULT 20 CHECK (points_awarded >= 0),
  CHECK ((status = 'collected') = (collected_at IS NOT NULL)),
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, tracking),
  FOREIGN KEY (workspace_id, customer_id) REFERENCES customers(workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX parcels_recent ON parcels(workspace_id, arrived_at DESC);
CREATE INDEX parcels_owned ON parcels(workspace_id, customer_id, arrived_at DESC);

CREATE TABLE rewards (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('Drink', 'Stationery', 'Extra')),
  cost INTEGER NOT NULL CHECK (cost > 0),
  stock INTEGER NOT NULL CHECK (stock >= 0),
  revision INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (workspace_id, id)
);

CREATE TABLE redemptions (
  workspace_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  reward_id TEXT NOT NULL,
  reward_name TEXT NOT NULL,
  points INTEGER NOT NULL CHECK (points > 0),
  redeemed_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, customer_id, request_id),
  FOREIGN KEY (workspace_id, customer_id) REFERENCES customers(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, reward_id) REFERENCES rewards(workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX redemptions_recent ON redemptions(workspace_id, customer_id, redeemed_at DESC);
CREATE INDEX redemptions_reward ON redemptions(workspace_id, reward_id);

CREATE TRIGGER award_collection_points AFTER UPDATE OF status ON parcels
WHEN NEW.status = 'collected' AND OLD.status <> 'collected'
BEGIN
  UPDATE customers SET points = points + NEW.points_awarded
  WHERE workspace_id = NEW.workspace_id AND id = NEW.customer_id;
END;

CREATE TRIGGER debit_redemption AFTER INSERT ON redemptions
BEGIN
  UPDATE customers SET points = points - NEW.points
  WHERE workspace_id = NEW.workspace_id AND id = NEW.customer_id;
  UPDATE rewards SET stock = stock - 1, revision = revision + 1
  WHERE workspace_id = NEW.workspace_id AND id = NEW.reward_id;
END;
