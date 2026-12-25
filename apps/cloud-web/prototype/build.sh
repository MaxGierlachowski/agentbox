#!/bin/sh
# Builds the dashboard part of the prototype into $1/saas.js
set -e
cd "$(dirname "$0")"
bunx @tailwindcss/cli -i saas.css -o saas.out.css --minify
bun build main.tsx --outfile "$1/saas.js" --minify --define process.env.NODE_ENV='"production"' --target browser
