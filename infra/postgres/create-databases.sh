#!/bin/sh
# One database and one login per service. A service can only connect to its own
# database, so sharing the cluster does not break "database per service".
# Patroni calls this with a superuser connection string.
set -eu

for service in users events orders tickets; do
  psql "$1" -v ON_ERROR_STOP=1 -v name="$service" -v password="$SERVICE_DB_PASSWORD" <<'SQL'
CREATE ROLE :"name" LOGIN PASSWORD :'password';
CREATE DATABASE :"name" OWNER :"name";
REVOKE CONNECT ON DATABASE :"name" FROM PUBLIC;
SQL
done
