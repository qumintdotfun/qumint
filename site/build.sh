#!/bin/sh
# Builds dist/: lib.js (heavy, rarely changes) + app.js (pages) + index.html + config.js.
# Usage: sh build.sh [devnet|mainnet]   (default devnet). Only config.js differs.
set -e
cd "$(dirname "$0")"
NET=${1:-devnet}
mkdir -p dist
npx esbuild src/lib.js --bundle --format=esm --platform=browser --target=es2022 --minify --define:global=globalThis --loader:.wasm=binary --outfile=dist/lib.js --log-level=warning
LV=$(sha256sum dist/lib.js | cut -c1-10)
npx esbuild src/app.js --bundle --format=esm --platform=browser --target=es2022 --minify --external:./lib.js --outfile=dist/app.js --log-level=warning
sed -i "s#\"./lib.js\"#\"./lib.js?v=$LV\"#" dist/app.js
AV=$(sha256sum dist/app.js | cut -c1-10)
cp "config/config.$NET.js" dist/config.js
CV=$(sha256sum dist/config.js | cut -c1-10)
cp index.html dist/index.html
sed -i "s#src=\"./app.js[^\"]*\"#src=\"./app.js?v=$AV\"#" dist/index.html
sed -i "s#src=\"./config.js[^\"]*\"#src=\"./config.js?v=$CV\"#" dist/index.html
ls -la dist
