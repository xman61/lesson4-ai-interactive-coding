#!/bin/zsh
set -eu
cd "${0:A:h}"
url="$(python3 ./serve_review.py --start "$@")"
/usr/bin/open "$url"
