#!/usr/bin/env bash
# Gera um .env local com senhas aleatórias fortes e permissão 600 (só você lê).
set -euo pipefail
[ -e .env ] && { echo "Já existe um .env. Apague-o antes se quiser regenerar."; exit 1; }
umask 077
cat > .env <<ENV
NODE_ENV=development
DB_NAME=agroivent
DB_ADMIN_USER=agroivent_admin
DB_ADMIN_PASSWORD=$(openssl rand -hex 24)
DB_APP_USER=agroivent_app
DB_APP_PASSWORD=$(openssl rand -hex 24)
JWT_SECRET=$(openssl rand -hex 32)
ENV
echo ".env criado com permissão 600. Não faça commit dele."
