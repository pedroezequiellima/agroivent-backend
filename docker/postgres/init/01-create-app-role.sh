#!/bin/bash
# Executado UMA vez, só quando o volume do banco é criado do zero.
# Cria o usuário da aplicação SEM poderes administrativos.
set -euo pipefail

psql -v ON_ERROR_STOP=1 \
     --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
     -v app_user="$APP_DB_USER" -v app_pass="$APP_DB_PASSWORD" -v db_name="$POSTGRES_DB" <<'SQL'

-- Extensão geográfica (exige superusuário, por isso é criada aqui e não pelo app)
CREATE EXTENSION IF NOT EXISTS postgis;

-- Usuário do app: pode logar e usar o seu banco; nada além disso
CREATE ROLE :"app_user" LOGIN PASSWORD :'app_pass'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;

-- Ninguém (PUBLIC) se conecta ao banco por padrão; só o app e o admin
REVOKE ALL ON DATABASE :"db_name" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"db_name" TO :"app_user";

-- O app é dono do schema public: o TypeORM consegue criar tabelas em ambiente local
-- (em produção, use um papel de migrations separado e dê só DML ao app).
ALTER SCHEMA public OWNER TO :"app_user";
SQL
