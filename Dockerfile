# syntax=docker/dockerfile:1.7
# AgroIvent backend: NestJS (Node) + motor de cálculo Python
# Build em múltiplos estágios: o que vai para produção não contém
# compilador, devDependencies, código de teste nem credenciais.

ARG NODE_VERSION=22

# ---------- 1) todas as dependências (inclui dev, só para compilar) ----------
FROM node:${NODE_VERSION}-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# ---------- 2) compila o TypeScript ----------
FROM deps AS build
COPY tsconfig*.json nest-cli.json ./
COPY src ./src
RUN npm run build

# ---------- 3) somente dependências de produção ----------
FROM node:${NODE_VERSION}-bookworm-slim AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

# ---------- 4) imagem final ----------
FROM node:${NODE_VERSION}-bookworm-slim AS runtime

ENV NODE_ENV=production \
    PORT=3000 \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PATH="/opt/venv/bin:$PATH"

# Python para o motor de cálculo, em ambiente virtual isolado
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-venv ca-certificates \
 && rm -rf /var/lib/apt/lists/*

COPY src/engine/scripts/requirements.txt /tmp/requirements.txt
RUN python3 -m venv /opt/venv \
 && /opt/venv/bin/pip install --no-cache-dir -r /tmp/requirements.txt \
 && rm /tmp/requirements.txt

# Usuário sem privilégios (UID fixo, sem shell, sem home)
RUN groupadd --system --gid 10001 app \
 && useradd  --system --uid 10001 --gid app --no-create-home --shell /usr/sbin/nologin app

WORKDIR /app

# O código pertence ao root e fica somente leitura para o usuário "app"
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build     /app/dist         ./dist
COPY package.json ./
COPY src/engine/scripts ./src/engine/scripts

# Únicas pastas onde o app pode escrever
RUN mkdir -p /app/uploads /app/src/engine/scripts/outputs \
 && chown -R app:app /app/uploads /app/src/engine/scripts/outputs

USER 10001:10001
EXPOSE 3000

# Qualquer resposta HTTP (mesmo 401, por causa do JwtAuthGuard) prova que o servidor está de pé
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/').then(()=>process.exit(0)).catch(()=>process.exit(1))"

CMD ["node", "dist/main.js"]
