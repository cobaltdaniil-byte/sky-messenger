-- Initial PostgreSQL schema for Cobalt Realty Radar.
-- This file is a migration draft; it is not applied to the production VDS.

CREATE TABLE IF NOT EXISTS source (
    id SMALLSERIAL PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    access_mode TEXT NOT NULL DEFAULT 'pending'
        CHECK (access_mode IN ('pending', 'official_api', 'partner_feed', 'manual_import', 'public_page')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS property (
    id BIGSERIAL PRIMARY KEY,
    city TEXT NOT NULL,
    category TEXT NOT NULL,
    deal TEXT NOT NULL CHECK (deal IN ('sale', 'rent')),
    address_normalized TEXT NOT NULL,
    rooms SMALLINT,
    area_sqm NUMERIC(8,2),
    floor SMALLINT,
    floors_total SMALLINT,
    building_year SMALLINT,
    latitude NUMERIC(10,7),
    longitude NUMERIC(10,7),
    dedupe_status TEXT NOT NULL DEFAULT 'single'
        CHECK (dedupe_status IN ('single', 'matched', 'needs_review')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_property_search
    ON property (city, category, deal, area_sqm, rooms);
CREATE INDEX IF NOT EXISTS idx_property_address
    ON property (city, address_normalized);

CREATE TABLE IF NOT EXISTS source_listing (
    id BIGSERIAL PRIMARY KEY,
    property_id BIGINT REFERENCES property(id) ON DELETE SET NULL,
    source_id SMALLINT NOT NULL REFERENCES source(id),
    external_id TEXT NOT NULL,
    source_url TEXT,
    title TEXT,
    description TEXT,
    address_raw TEXT,
    price_current BIGINT CHECK (price_current IS NULL OR price_current >= 0),
    currency CHAR(3) NOT NULL DEFAULT 'RUB',
    status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'removed', 'unknown', 'blocked')),
    first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    source_updated_at TIMESTAMPTZ,
    raw_fields JSONB NOT NULL DEFAULT '{}'::jsonb,
    UNIQUE (source_id, external_id)
);

CREATE INDEX IF NOT EXISTS idx_source_listing_property
    ON source_listing (property_id);
CREATE INDEX IF NOT EXISTS idx_source_listing_status_seen
    ON source_listing (status, last_seen_at DESC);

CREATE TABLE IF NOT EXISTS price_observation (
    id BIGSERIAL PRIMARY KEY,
    source_listing_id BIGINT NOT NULL REFERENCES source_listing(id) ON DELETE CASCADE,
    price_rub BIGINT NOT NULL CHECK (price_rub >= 0),
    observed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    source_updated_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_price_history
    ON price_observation (source_listing_id, observed_at DESC);

CREATE TABLE IF NOT EXISTS collection_run (
    id BIGSERIAL PRIMARY KEY,
    source_id SMALLINT REFERENCES source(id),
    city TEXT NOT NULL,
    category TEXT NOT NULL,
    deal TEXT NOT NULL,
    started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at TIMESTAMPTZ,
    status TEXT NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'running', 'success', 'partial', 'blocked', 'failed')),
    http_status INTEGER,
    items_seen INTEGER NOT NULL DEFAULT 0,
    error_code TEXT,
    error_summary TEXT
);
