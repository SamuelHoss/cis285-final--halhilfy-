#!/usr/bin/env bash
# CIS 285 Final Project – runs once after the Codespace / dev container is created.
set -euo pipefail

# 1. Environment file. .env.example points to postgres:1234@localhost, which is
#    correct here because the app shares the db container's network.
#    (Upstream's container.env.example uses ${POSTGRES_PASSWORD}, which Prisma's
#    dotenv loader does not expand, so it is NOT used.)
if [ ! -f .env ]; then
  cp .env.example .env
fi

# 2. In GitHub Codespaces the app is opened at https://<name>-3000.app.github.dev.
#    Spliit only accepts Server Actions from localhost:3000 or BASE_URL, so set it.
if [ -n "${CODESPACE_NAME:-}" ]; then
  url="https://${CODESPACE_NAME}-3000.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}"
  if grep -q '^BASE_URL=' .env; then
    sed -i "s|^BASE_URL=.*|BASE_URL=${url}|" .env
  else
    echo "BASE_URL=${url}" >> .env
  fi
fi

# 3. Wait for PostgreSQL (normally already healthy).
for _ in $(seq 1 60); do
  (echo > /dev/tcp/127.0.0.1/5432) >/dev/null 2>&1 && break
  sleep 1
done

# 4. Install dependencies. Spliit's "postinstall" script runs
#    `prisma migrate deploy && prisma generate`, so this also applies ALL
#    migrations, including the ones students add.
npm ci || npm install

# 5. Load the student's demo data, if the project defines it (required for the final).
if npm run | grep -q 'seed:demo'; then
  npm run seed:demo
fi

echo "Setup complete. The app starts automatically on port 3000 (npm run dev)."
