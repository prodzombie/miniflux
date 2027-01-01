#!/bin/bash
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail

if [[ $(uname -s) != Darwin ]]; then
    echo "This verification script runs on macOS only." >&2
    exit 1
fi

umask 077
root=$(cd "$(dirname "$0")/.." && pwd -P)
[[ -f "$root/main.go" && -f "$root/go.mod" && -d "$root/internal/api" ]] || {
    echo "A complete Miniflux checkout is required." >&2
    exit 1
}
for command in go gofmt node npm docker rsync openssl curl golangci-lint make; do
    command -v "$command" >/dev/null || { echo "Missing $command" >&2; exit 1; }
done
unset STUDIO_TEST_DATABASE_URL DATABASE_URL TEST_DATABASE_URL PGHOST PGPORT PGDATABASE PGSERVICE PGPASSWORD
unset PGUSER PGOPTIONS GOFLAGS MAKEFLAGS GITHUB_TOKEN
export GOWORK=off
node -e 'if (Number(process.versions.node.split(".")[0]) < 22) process.exit(1)' || { echo "Node 22 or later required" >&2; exit 1; }
work=$(mktemp -d "/tmp/miniflux-studio.XXXXXXXX")
container=
server=
cleanup() {
    if [[ -n "$server" ]]; then
        kill "$server" 2>/dev/null || true
        wait "$server" 2>/dev/null || true
    fi
    if [[ -n "$container" ]]; then
        docker rm -fv "$container" >/dev/null || true
    fi
    rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
artifacts=$(mktemp -d "${ARTIFACT_PATH:-/tmp}/studio-results.XXXXXXXX")
echo "Verification artifacts in $artifacts"
mkdir "$work/src"
for item in .golangci.yml Makefile go.mod go.sum main.go internal client packaging tests; do
    rsync -a --safe-links --exclude=.env --exclude=node_modules "$root/$item" "$work/src/"
done
cd "$work/src"

failed=0
check() {
    local name=$1
    shift
    echo "Testing $name"
    if "$@" > "$artifacts/$name.log" 2>&1; then
        echo "PASS $name"
    else
        echo "FAIL $name ($artifacts/$name.log)" >&2
        tail -n 25 "$artifacts/$name.log" >&2
        failed=1
    fi
}

check gofmt gofmt -d -e .
cp "$artifacts/gofmt.log" "$artifacts/gofmt.diff"
if [[ -s "$artifacts/gofmt.diff" ]]; then
    failed=1
    gofmt -w -e .
fi
cat > "$work/register.mjs" <<'JS'
import test from "node:test";
globalThis.Deno = {test};
JS
check js node --import "$work/register.mjs" --test tests/*.test.mjs internal/ui/static/reading.test.mjs
check unit make test
check vet go vet ./...
check lint make lint
check indexing go test ./internal/storage -run '^$' -bench '^BenchmarkStudioIndex$' -benchtime=3x -count=3 -benchmem
check build go build -o "$work/miniflux" .
[[ -x "$work/miniflux" ]] || exit 1

pgpass=$(openssl rand -hex 24)
if [[ -n "${DOCKER_CONTEXT:-}" || -z "${DOCKER_HOST:-}" ]]; then
    endpoint=$(docker context inspect --format '{{.Endpoints.docker.Host}}')
else
    endpoint=$DOCKER_HOST
fi
[[ "$endpoint" == unix:///* ]] || { echo "Use a local Docker context on this Mac" >&2; exit 1; }
unset DOCKER_CONTEXT
export DOCKER_HOST="$endpoint"
check linux-amd64 docker build --platform linux/amd64 -f packaging/docker/alpine/Dockerfile .
container=$(docker run --detach --rm --publish 127.0.0.1::5432 \
    --env "POSTGRES_PASSWORD=$pgpass" --env POSTGRES_DB=studio_smoke \
    "${STUDIO_POSTGRES_IMAGE:-postgres:17-alpine}")
pg() {
    docker exec -i "$container" psql -X -v ON_ERROR_STOP=1 -U postgres -d studio_smoke "$@"
}
for i in {1..60}; do
    if docker exec "$container" pg_isready -h 127.0.0.1 -U postgres -d studio_smoke >/dev/null; then
        break
    fi
    sleep 1
done
pg -c 'CREATE DATABASE miniflux_test'
mapping=$(docker port "$container" 5432/tcp)
[[ "$mapping" =~ ^127\.0\.0\.1:[0-9]+$ ]] || exit 1
db="postgres://postgres:$pgpass@$mapping"
for package in storage api googlereader fever; do
    check "integration-$package" env "TEST_DATABASE_URL=$db/miniflux_test?sslmode=disable" \
        go test -v -count=1 "./internal/$package"
done

port=$(node -e 'const net = require("node:net"); const server = net.createServer();
    server.listen(0,"127.0.0.1",()=>{console.log(server.address().port); server.close()})')
base="http://127.0.0.1:$port"
password=$(openssl rand -hex 24)
env -i "PATH=$PATH" "HOME=$work" "DATABASE_URL=$db/studio_smoke?sslmode=disable" \
    "LISTEN_ADDR=127.0.0.1:$port" "BASE_URL=$base" RUN_MIGRATIONS=1 CREATE_ADMIN=1 \
    ADMIN_USERNAME=studio "ADMIN_PASSWORD=$password" DISABLE_SCHEDULER_SERVICE=1 \
    "$work/miniflux" > "$artifacts/server.log" 2>&1 &
server=$!
for i in {1..60}; do
    kill -0 "$server" 2>/dev/null || { echo "Server failed to start. See $artifacts/server.log" >&2; exit 1; }
    if curl --noproxy '*' -fsS --max-time 2 "$base/healthcheck" >/dev/null 2>&1; then
        break
    fi
    sleep 1
done
curl --noproxy '*' -fsS "$base/healthcheck" >/dev/null
check remigrate env -i "PATH=$PATH" "HOME=$work" "DATABASE_URL=$db/studio_smoke?sslmode=disable" "$work/miniflux" -migrate
pg <<'SQL'
BEGIN;
UPDATE users SET theme='system_sans_serif',timezone='Europe/Rome',language='en_US' WHERE username='studio';
INSERT INTO users (username,password,theme,timezone,language) SELECT 'other',password,theme,timezone,language FROM users WHERE username='studio';
INSERT INTO categories (user_id,title) SELECT id,'Studio fixtures' FROM users WHERE username='studio';
INSERT INTO feeds (user_id,category_id,feed_url,site_url,title,disabled)
SELECT user_id,id,'https://example.invalid/rss','https://example.invalid','Studio feed',true
FROM categories WHERE title='Studio fixtures';
INSERT INTO entries (user_id,feed_id,hash,title,url,published_at,changed_at,content,author,tags,reading_time,language,comments_url)
SELECT user_id,id,md5(n::text),'Field notes part ' || n,'https://example.invalid/' || n,
    now()-n*interval '1 minute',now(),'<p>Text for chapter ' || n || '</p>',
    'Ada',ARRAY['Books'],1,'en',''
FROM feeds CROSS JOIN generate_series(1,3) AS n WHERE title='Studio feed';
UPDATE entries SET content='<p>Revised chapter 1</p><p>A winter walk along the river, from the old railway bridge to the floodplain.</p><pre><code class="language-go">func main() { println(42) }</code></pre>' WHERE title='Field notes part 1';
COMMIT;
SQL

check studio-db env "STUDIO_TEST_DATABASE_URL=$db/studio_smoke?sslmode=disable" \
    go test -count=1 -run '^TestStudio' ./internal/storage

for modules in "${PLAYWRIGHT_NODE_MODULES:-}" "$root/node_modules" "$root/../node_modules"; do
    if [[ -n "$modules" && -d "$modules/playwright" ]]; then
        ln -s "$(cd "$modules" && pwd -P)" "$work/src/node_modules"
        break
    fi
done
if [[ ! -d node_modules/playwright ]]; then
    npm install --prefix "$work" --ignore-scripts --no-audit --no-fund playwright@1.65.1
    "$work/node_modules/.bin/playwright" install chromium webkit
fi
check offline-browser node tests/studio_offline_browser.mjs
check browsers env "STUDIO_ARTIFACTS=$artifacts" "STUDIO_URL=$base" "STUDIO_PASSWORD=$password" node tests/studio-browser.mjs
check epub epubcheck "$artifacts/edition.epub"
pg <<'SQL'
INSERT INTO users (username,password,theme,timezone,language)
SELECT 'search-'||engine,password,theme,timezone,language FROM users
CROSS JOIN unnest(ARRAY['chromium','webkit']) engine WHERE username='studio';
INSERT INTO categories (user_id,title)
SELECT id,'Search fixtures' FROM users WHERE username IN ('search-chromium','search-webkit');
INSERT INTO feeds (user_id,category_id,feed_url,site_url,title,disabled,hide_globally)
SELECT user_id,id,'https://example.invalid/'||source,'https://example.invalid',source,true,source='Hidden'
FROM categories CROSS JOIN unnest(ARRAY['Visible','Hidden']) source WHERE title='Search fixtures';
INSERT INTO entries (user_id,feed_id,hash,title,url,published_at,changed_at,content,author,tags,reading_time,language,comments_url,status,document_vectors)
SELECT user_id,id,n::text,headline,'https://example.invalid/'||n,now()-n*interval '1 month',now()-n*interval '1 day',
    body,'Ada',ARRAY[]::text[],1,'en','',CASE WHEN n>=8 THEN 'unread' ELSE 'read' END::entry_status,
    setweight(to_tsvector(headline),'A') || setweight(to_tsvector(body),'B')
FROM feeds CROSS JOIN generate_series(1,9) n
CROSS JOIN LATERAL (SELECT CASE WHEN n=9 THEN 'Lighthouse journal' ELSE title||' article '||n END AS headline,
    CASE WHEN n=8 THEN '<p>'||repeat('coast ',750)||'lighthouse by the sea</p>' ELSE '<p>Field notes</p>' END AS body) fixture
WHERE title='Visible' OR (title='Hidden' AND n=1);
INSERT INTO studio_docs(user_id,kind,key,data)
SELECT user_id,'snooze',id::text,jsonb_build_object('until',now()+interval '1 day')
FROM entries WHERE title='Visible article 1';
SQL
check search-browser env "STUDIO_URL=$base" "STUDIO_PASSWORD=$password" node tests/search-browser.mjs
for size in 1000 10000 100000; do
    pg -v volume="$size" -f - < tests/studio-benchmark.sql > "$artifacts/bench-$size.log"
done
exit "$failed"
