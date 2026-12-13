-- Runs once, on first start of an empty volume, as the owner (POSTGRES_USER).
-- app_user is the restricted role the app connects as: it owns nothing and has
-- no BYPASSRLS, so row-level security applies to it. Table grants come from migrations.
\set ON_ERROR_STOP on
\getenv app_user_password APP_USER_PASSWORD

\if :{?app_user_password}
\else
  \warn 'APP_USER_PASSWORD is not set; add it to .env.local (see .env.example)'
\endif

CREATE ROLE app_user LOGIN PASSWORD :'app_user_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;

CREATE DATABASE askmydoc_test;

\connect askmydoc
CREATE EXTENSION IF NOT EXISTS vector;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT CONNECT ON DATABASE askmydoc TO app_user;
GRANT USAGE ON SCHEMA public TO app_user;

\connect askmydoc_test
CREATE EXTENSION IF NOT EXISTS vector;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT CONNECT ON DATABASE askmydoc_test TO app_user;
GRANT USAGE ON SCHEMA public TO app_user;
