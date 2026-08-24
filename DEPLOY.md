# Deploying to an AWS EC2 instance — HTTP demo

This is the **plain-HTTP demo setup**: one EC2 instance, one Node process, no
domain name, no certificate, no nginx. You open `http://<your-elastic-ip>/` and
the app behaves exactly as it does on your laptop.

Locally the project is two processes — Vite on 5173 serving the UI, Express on
4000 serving the API, with Vite proxying `/api` between them. On the server there
is no Vite, so Express serves the built client itself and everything collapses
into one process on port 80:

```
                                EC2 instance
  browser ──HTTP──▶ node :80 ──▶ mysqld :3306 (localhost only)
                    Express +     │
                    client/dist   └─ server/uploads/ on the EBS volume
```

Because the UI and the API now share one origin, the client's relative
`fetch('/api/...')` calls work unchanged. Nothing in `client/src` was modified.

> **Read this once and move on.** Over plain HTTP, login passwords cross the
> network as readable text — and in this design that password is what unseals the
> user's RSA private key. That is fine for a classroom demo, but: use throwaway
> passwords, don't leave the instance running afterwards, and if you want to be
> careful, restrict port 80 in the security group to your own IP instead of the
> whole internet. Adding HTTPS later is a small job — see the last section.

---

## Which instance

**`t3.small` — 2 vCPU, 2 GiB RAM, 20 GiB gp3, Ubuntu 24.04 LTS.**

| | Verdict |
|---|---|
| `t3.micro` (1 GiB, free tier) | **Too small as-is.** MySQL 8 idles around 400 MB and `vite build` peaks near 1 GB — the build gets OOM-killed. Usable *only* if you add 2 GB of swap, or build the client on your laptop and upload `client/dist`. |
| **`t3.small` (2 GiB)** | **Recommended.** Node, MySQL and a client build all fit comfortably. Roughly $15 a month on-demand — far less if you stop the instance between demos, which you should. |
| `t3.medium` (4 GiB) | Only if a whole class hits it at once, or you raise `MAX_FRAGMENT_BYTES` well above 2 MB. |
| `t4g.small` (Graviton/ARM) | Same specs, ~20% cheaper. Node 20 and MySQL 8 both have arm64 builds, so it works — `t3.small` is just the safer default. |

The workload is bursty rather than sustained — RSA-2048 keygen at registration,
bcrypt at login, a flurry of small MySQL writes during a transmission — which is
exactly what a burstable `t3` is designed for. No need for a compute- or
memory-optimised family.

**Storage.** 20 GiB gp3. The `packets` table stores every transmitted copy as
base64, so one 2 MB file at 512-byte packets is ~4,000 rows and ~2.7 MB of payload
*per attempt*, and duplicates and retransmissions add more on top.

**Security group.**

| Port | Source | Why |
|---|---|---|
| 22 | your IP only | SSH |
| 80 | 0.0.0.0/0 (or your IP) | the site |

Do **not** open 3306, 4000 or 5173. MySQL stays bound to `127.0.0.1`.

Attach an **Elastic IP** so the address survives a stop/start — otherwise the
public IP changes every time you restart the instance and you have to re-share
the link.

---

## Steps

### 1. Base packages

```bash
sudo apt update && sudo apt upgrade -y
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs mysql-server git
node -v            # expect v20.x
```

### 2. MySQL

```bash
sudo mysql_secure_installation      # set a real root password

sudo mysql -e "CREATE USER 'sdt'@'localhost' IDENTIFIED BY 'PUT-A-PASSWORD-HERE';"
sudo mysql -e "GRANT ALL PRIVILEGES ON secure_doc_transfer.* TO 'sdt'@'localhost';"
sudo mysql -e "GRANT CREATE ON *.* TO 'sdt'@'localhost';"   # db:setup creates the schema
sudo mysql -e "FLUSH PRIVILEGES;"
```

On 2 GiB, cap InnoDB so mysqld and Node are not fighting over memory. Add to
`/etc/mysql/mysql.conf.d/mysqld.cnf` under `[mysqld]`:

```ini
innodb_buffer_pool_size = 256M
bind-address            = 127.0.0.1
```

then `sudo systemctl restart mysql`.

> **Do not copy your local MySQL dump to the server.** The `documents.stored_path`
> column holds absolute Windows paths (`D:\Arun\...`) that do not exist on Linux,
> so fragmentation and retransmission would fail. Run `npm run db:setup` on the
> server for a fresh schema and freshly seeded demo users.

### 3. The code

```bash
sudo mkdir -p /opt/sdt && sudo chown $USER:$USER /opt/sdt
# git clone <your repo> /opt/sdt   — or scp the folder up, minus node_modules
cd /opt/sdt

cd server && npm ci --omit=dev && cd ..
cd client && npm ci && npm run build && cd ..     # produces client/dist
```

The `npm run build` in `client/` is the step people forget. Express refuses to
start in server mode without `client/dist/index.html`, and says so.

### 4. `server/.env`

```bash
cp server/.env.example server/.env
nano server/.env
```

Change these four from their local values:

```ini
PORT=80
SERVE_CLIENT=true                       # Express serves client/dist itself

DB_USER=sdt
DB_PASSWORD=PUT-A-PASSWORD-HERE

JWT_SECRET=<paste the output of: openssl rand -hex 32>
```

`CLIENT_ORIGIN` is unused once `SERVE_CLIENT=true` — the UI and API share an
origin, so there is no CORS to configure and no public URL baked in anywhere.
That is deliberate: the same build works on any IP.

Everything else — packet sizes, upload limits, retransmit rounds — stays exactly
as it is locally, so the demo behaves identically.

### 5. Seed the database

```bash
cd /opt/sdt/server && npm run db:setup
```

Same three demo accounts, password `arun123`. Those credentials are published in
this repo's README, so on a public instance either change them or accept that
anyone who finds the URL can log in.

### 6. Run it as a service

Port 80 is privileged, so systemd grants the capability rather than running the
whole thing as root:

```bash
sudo tee /etc/systemd/system/sdt.service > /dev/null <<'EOF'
[Unit]
Description=Secure Document Transfer
After=network.target mysql.service

[Service]
Type=simple
User=ubuntu
WorkingDirectory=/opt/sdt/server
ExecStart=/usr/bin/node src/index.js
Restart=always
RestartSec=5
Environment=NODE_ENV=production

# Bind port 80 without running as root.
AmbientCapabilities=CAP_NET_BIND_SERVICE

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now sdt
sudo systemctl status sdt
curl -s localhost/api/health      # {"ok":true,"database":"connected"}
```

**One process only.** If you prefer PM2, use `pm2 start src/index.js` — never
`pm2 start -i max` or cluster mode. The signing-session store is an in-memory
`Map` ([server/src/keyvault.js](server/src/keyvault.js)), so a second worker would
not hold the password needed to sign, and uploads would fail at random with
*"Signing session expired."* Same reason: don't put two instances behind a load
balancer.

### 7. Open it

```
http://<your-elastic-ip>/
```

That's the whole thing. No nginx, no proxy config, no certificate.

Check `/api/health` in the browser first — if it says `"database":"connected"`,
everything downstream works.

### 8. Redeploying after a change

```bash
cd /opt/sdt && git pull
cd client && npm run build && cd ..
sudo systemctl restart sdt
```

---

## Running the demo remotely

The README's demo script assumes two browser windows side by side. That still
works, and it works better now — you can genuinely put the sender and receiver on
**two different machines**, which makes the point far more convincingly than two
windows on one laptop:

- You log in as Arun on your machine.
- Someone else opens the same URL and logs in as Bob.
- Bob reads out his receive code; you type it in. The transfer animates on both
  screens.

Because it is one shared server, both sides see the same packets in the same
database — the receive-code handshake is doing real work rather than being
theatre.

---

## What behaves differently from local, and why

Worth knowing before the demo rather than during it.

- **Restarting the service logs everyone out of signing.** The password that
  unseals each private key lives in memory for the session. `systemctl restart
  sdt` clears it, and the next upload returns *"Signing session expired — please
  log in again."* Users just log in again. Restart before the demo, not during.
- **`server/uploads/` lives on the instance's EBS volume.** It survives reboots
  and stop/starts, but not termination, and it is not in the database — the
  original file is re-read from disk for fragmentation, retransmission and packet
  export. Snapshot the volume, not just a MySQL dump.
- **Real network latency stacks on top of the simulated latency.** The
  simulator's `baseDelayMs` and jitter are applied server-side; the browser's
  500 ms polling now crosses the internet on top of that. gzip is enabled on the
  server for exactly this reason (it cuts each `/stream` poll by ~90%), but a
  100 KB file at 1 KB packets still animates far better remotely than a 2 MB file
  at 512-byte packets does. Use the small file for the demo.
- **Registration is open to anyone who finds the URL.** There is no invite check.
  Stop the instance between demos (`sudo systemctl stop sdt`, or stop the EC2
  instance outright) or restrict port 80 to the IPs you expect.
- **The `/api/dev/tamper` hook is live.** It is authenticated and limited to your
  own documents, so it is not a hole — but it is a demo tool on a public host,
  which is better said out loud than discovered.

## What did *not* need to change

Nothing in `client/src`, nothing in `server/src/core`, nothing in the routes or
services. The cryptography, fragmentation, simulation, reassembly and
verification run identically — they operate on buffers and database rows and have
no idea whether they are on a laptop or an EC2 instance.

The only changes were in [server/src/index.js](server/src/index.js) and
[server/src/config.js](server/src/config.js): serve the built client so the
client's relative `/api` paths resolve without Vite, bind all interfaces, and
gzip responses.

## If you later want HTTPS

You need a hostname — Let's Encrypt will not issue for a bare IP. A free
DuckDNS subdomain pointed at your Elastic IP is enough. Then: set `PORT=4000` in
`.env`, drop `AmbientCapabilities` from the service file, put nginx in front
proxying `/` to `127.0.0.1:4000`, and run `certbot --nginx`. Two things to
remember in the nginx block, because both cause confusing failures:
`client_max_body_size 60m` (the 1 MB default rejects uploads with a 413 before
Express sees them) and `proxy_read_timeout 300s` (a slow transmission with
retransmission rounds outlives the 60 s default). Add `app.set('trust proxy', 1)`
in `server/src/index.js` at that point too — it is deliberately absent now, since
with no proxy in front it would mean trusting an `X-Forwarded-For` header sent by
anyone.
