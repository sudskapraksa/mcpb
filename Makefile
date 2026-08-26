.PHONY: package clean

VERSION ?= $(shell git describe --tags --dirty 2>/dev/null | sed 's/^v//' || echo "0.0.0-dev")
ifeq ($(VERSION),)
VERSION := 0.0.0-dev
endif


# package assembles all distributable files under ./dist/sudskapraksa, then packs them
# into ./dist/sudskapraksa.mcpb.  The source tree is never modified.
package: clean
	mkdir -p dist/sudskapraksa/assets dist/sudskapraksa/server
	cp assets/icon.png dist/sudskapraksa/assets/
	cp LICENSE        dist/sudskapraksa/
	cp README.md      dist/sudskapraksa/
	jq --arg ver "$(VERSION)" '.version = $$ver' \
	  manifest.json > dist/sudskapraksa/manifest.json
	jq --arg ver "$(VERSION)" '{name: .name, version: $$ver, type: .type}' \
	  package.json > dist/sudskapraksa/package.json
	./node_modules/.bin/esbuild src/index.js \
		--bundle \
		--platform=node \
		--format=esm \
		--define:PACKAGE_VERSION='"$(VERSION)"' \
		--outfile=dist/sudskapraksa/server/index.js
	npx --yes @anthropic-ai/mcpb pack ./dist/sudskapraksa ./dist/sudskapraksa-v$(VERSION).mcpb

clean:
	rm -rf dist/
