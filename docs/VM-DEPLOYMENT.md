# Deploy rechat.ksx.app on the existing VM

Inspected VM: `root@157.85.96.71`, CentOS, with Docker Caddy already publishing ports 80/443. Proxy Compose: `/srv/proxy/compose.yml`; proxy configuration: `/srv/proxy/Caddyfile`; container: `edge-proxy-caddy-1`; shared external network: `web`. Existing site: `beyondborders.ksx.app`. No remote deployment/configuration was changed during inspection.

Use the existing edge proxy for TLS. It routes `/api/*` directly to `rechat-api:3001` and other requests to `rechat-web:8080`. This avoids a second proxy hop for API requests and preserves the client address used for rate limits. REChat publishes no host ports. Both services join the existing trusted `web` network and also their own Compose network. The SQLite volume is private to the backend.

## 1. DNS

Add an A record at the DNS provider for `ksx.app`:

| Type | Name | Value |
| --- | --- | --- |
| A | rechat | 157.85.96.71 |

No A/AAAA record was returned during inspection. Start with DNS-only if using a DNS provider with an HTTP proxy feature. Only add an AAAA record if the VM's working public IPv6 address is known. Ports 80 and 443 are already published by the existing proxy.

## 2. Upload source from the Mac

The following creates only the new REChat directory, and excludes local databases, credentials, build output, and dependencies:

```sh
ssh -i ~/.ssh/id_ed25519 root@157.85.96.71 'mkdir -p /srv/sites/rechat'
rsync -av -e 'ssh -i ~/.ssh/id_ed25519' \
  --exclude node_modules --exclude .git --exclude dist \
  --exclude data --exclude '.env*' --exclude '*.sqlite*' \
  --exclude test-results --exclude playwright-report \
  --exclude '*.tsbuildinfo' --exclude .DS_Store \
  /Users/sasori/Desktop/ReChat/website/rechat-frontend \
  /Users/sasori/Desktop/ReChat/website/rechat-backend \
  root@157.85.96.71:/srv/sites/rechat/
```

This starts with an empty server database; it does not migrate local accounts/chats.

## 3. Build and start REChat on the VM

```sh
ssh -i ~/.ssh/id_ed25519 root@157.85.96.71
cd /srv/sites/rechat/rechat-backend
docker compose -f compose.vm.yaml config --quiet
docker compose -f compose.vm.yaml up --build -d --wait
docker compose -f compose.vm.yaml ps
```

Use **only** `-f compose.vm.yaml`, not the local Compose file or a merged pair. The VM file enables secure cookies and the exact HTTPS origin without a .env file. The existing `web` network is reused.

Check upstream reachability from the actual edge proxy:

```sh
docker exec edge-proxy-caddy-1 wget -qO- http://rechat-api:3001/api/health
docker exec edge-proxy-caddy-1 wget -qO- http://rechat-web:8080/healthz
```

## 4. Add the new site to the existing Caddyfile

Back up the current file, then append the supplied block **once**. Do not replace the existing site block.

```sh
cp -a /srv/proxy/Caddyfile /srv/proxy/Caddyfile.before-rechat
cat /srv/sites/rechat/rechat-backend/deploy/rechat.caddy >> /srv/proxy/Caddyfile

docker exec edge-proxy-caddy-1 caddy validate \
  --config /etc/caddy/Caddyfile --adapter caddyfile
```

Only if validation succeeds:

```sh
docker exec edge-proxy-caddy-1 caddy reload \
  --config /etc/caddy/Caddyfile --adapter caddyfile
```

Append/edit the existing file in place. The proxy bind-mounts that single file with `:ro,Z`; replacing its inode via atomic rename can leave the container reading the old file. The existing proxy Compose file, certificate volumes, and public ports stay in place.

Caddy can obtain HTTPS certificates after DNS resolves to this VM. Reload applies the added route without restarting the existing site's application. Reference: [Caddy reload](https://caddyserver.com/docs/command-line#caddy-reload).

## 5. Verify

```sh
curl -fsS https://rechat.ksx.app/api/health
curl -I https://rechat.ksx.app/
curl -I https://beyondborders.ksx.app/
docker logs --tail 80 edge-proxy-caddy-1
```

Open the new site and verify guest chat, registration, sign-in, saved history, reload, and sign-out. Browser microphone access will use HTTPS. API docs will be at `https://rechat.ksx.app/api/openapi.json`.

## Update and rollback

For later app updates, repeat the source upload and run `docker compose -f compose.vm.yaml up --build -d --wait`. Do not use `down -v`; it deletes the database volume. Back up SQLite consistently as described in the backend README.

To undo the proxy change immediately (provided no other proxy edits happened after the backup):

```sh
cat /srv/proxy/Caddyfile.before-rechat > /srv/proxy/Caddyfile
docker exec edge-proxy-caddy-1 caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
docker exec edge-proxy-caddy-1 caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
cd /srv/sites/rechat/rechat-backend
docker compose -f compose.vm.yaml down
```

This keeps REChat's database volume. If the Caddyfile has since changed for other sites, remove only the REChat block instead of restoring the old full backup.
