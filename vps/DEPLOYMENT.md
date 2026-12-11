# HFEP 2027 — Netcup VPS Deployment & Access

- **Public URL:** `https://hfep.simple-systems.dev/`
- **VPS:** Netcup (`62.83.22.141`)
- **DNS:** Cloudflare zone `simple-systems.dev` — DNS-only (`proxied: false`) `A` record pointing to `62.83.22.141` (TLS handled automatically by Caddy)
- **Deploy root on VPS:** `/opt/ssd/deploy/hfep`
- **Infra scripts & configs:** `/home/temp/LOCAL/NETCUP/hfep/`

---

## 1. Accessing the VPS

SSH is **key-only** on port `22` (password auth disabled).

```bash
ssh root@62.83.22.141
# or, if configured in ~/.ssh/config:
ssh netcup
```

For full SSH key details, recovery/VNC notes, and workstation setup, see:
- [`/home/temp/LOCAL/NETCUP/netcup/docs/ACCESS.md`](/home/temp/LOCAL/NETCUP/netcup/docs/ACCESS.md)
- [`/home/temp/LOCAL/NETCUP/netcup/docs/DEPLOYMENTS.md`](/home/temp/LOCAL/NETCUP/netcup/docs/DEPLOYMENTS.md)
- [`/home/temp/LOCAL/NETCUP/cloudflare/README.md`](/home/temp/LOCAL/NETCUP/cloudflare/README.md)

---

## 2. Layout on the VPS

| Path | Purpose |
|------|---------|
| `/opt/ssd/deploy/hfep/current` | Symlink to the active release (`releases/<timestamp>/`) containing `web/dist`, `server/`, and `data/json/` |
| `/opt/ssd/deploy/hfep/releases/` | Timestamped release snapshots (atomic switch on deploy) |
| `/opt/ssd/deploy/hfep/data/hfep_validator.sqlite` | Persistent SQLite database (users, sessions, validations, audit logs) — preserved across deploys |
| `/opt/ssd/deploy/hfep/downloads/` | Synced documentary-requirement files served under `/local-files/*` |
| `/opt/ssd/deploy/hfep/compose.yml` | Runs `api` (`node:24-alpine`, port `8787`) and `web` (`caddy:2-alpine`, port `8080`, joined to `shared-proxy` as `hfep`) |
| `/opt/ssd/deploy/hfep/Caddyfile.app` | Internal Caddy config: serves `web/dist` (SPA fallback) and proxies `/api/*` and `/local-files/*` to `api:8787` |
| `/opt/ssd/deploy/company-only/Caddyfile` | Shared reverse proxy terminating HTTPS for `hfep.simple-systems.dev` → `hfep:8080` |

---

## 3. Updating the Web App (Frontend, Data, Backend)

### Rebuild frontend (if `web/src/` changed)

```bash
cd /home/temp/Code/BetterGovPH/Budget-2027/HFEP/web
npm run build
```

### Push release (`web/dist`, `server/`, `data/json/`)

```bash
bash /home/temp/LOCAL/NETCUP/hfep/scripts/deploy.sh
```

- **Frontend (`web/dist`) and JSON catalogs (`data/json`)** take effect immediately via the `current` symlink (no restart required).
- **Backend (`server/index.mjs`)** changes require restarting the API container:

```bash
ssh root@62.83.22.141 "cd /opt/ssd/deploy/hfep && docker compose restart api"
```

### Verify live

```bash
curl -fsSI https://hfep.simple-systems.dev/
curl -fsS https://hfep.simple-systems.dev/api/auth/me
```

---

## 4. Syncing `downloads/`

`downloads/` is synced separately with `rsync` (resumable with `--partial`) so regular app deploys stay small and fast:

```bash
bash /home/temp/LOCAL/NETCUP/hfep/scripts/sync-downloads.sh
```

No container restart is needed — `/opt/ssd/deploy/hfep/downloads` is mounted into the `api` container and served live under `/local-files/*`.

---

## 5. Common Operations on the VPS

```bash
# Container status
ssh root@62.83.22.141 "cd /opt/ssd/deploy/hfep && docker compose ps"

# API logs
ssh root@62.83.22.141 "cd /opt/ssd/deploy/hfep && docker compose logs --tail=50 api"

# Reload shared Caddy proxy (only needed if /opt/ssd/deploy/company-only/Caddyfile changes)
ssh root@62.83.22.141 "cd /opt/ssd/deploy/company-only && docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile"
```
