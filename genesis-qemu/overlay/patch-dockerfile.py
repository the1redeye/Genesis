from pathlib import Path
import sys

source = Path(sys.argv[1]).read_text()
old = 'RUN curl -Ls https://zlib.net/zlib-$ZLIB_VERSION.tar.xz | tar xJC /zlib --strip-components=1'
assert 'ARG ZLIB_VERSION=1.3.1' in source, 'Unexpected zlib version'
assert source.count(old) == 1, 'Unexpected upstream Dockerfile; check patch manually'
# A server can return an error page with status 200. A download counts only
# after both the HTTP transfer and the pinned SHA-256 verification succeed.
replacement = r'''RUN set -eu; archive=/tmp/zlib-1.3.1.tar.gz; \
    verified=0; \
    for round in 1 2 3; do \
      for url in https://github.com/madler/zlib/releases/download/v1.3.1/zlib-1.3.1.tar.gz https://zlib.net/fossils/zlib-1.3.1.tar.gz; do \
        rm -f "$archive"; \
        if curl -fSL --connect-timeout 15 --max-time 90 --retry 2 "$url" -o "$archive" \
          && echo "9a93b2b7dfdac77ceba5a558a580e74667dd6fede4585b91eefb60f03b72df23  $archive" | sha256sum -c -; then \
          verified=1; break 2; \
        fi; \
        echo "Rejected zlib download from $url (round $round)" >&2; \
      done; \
    done; \
    if [ "$verified" != 1 ]; then rm -f "$archive"; echo "No verified zlib 1.3.1 archive available" >&2; exit 1; fi; \
    tar -xzf "$archive" -C /zlib --strip-components=1; \
    rm -f "$archive"'''
Path(sys.argv[2]).write_text(source.replace(old, replacement))
