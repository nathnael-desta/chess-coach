INFISICAL_PROJECT_ID ?= 5588f971-1fcd-43f6-bc1e-65c98624c23b
INFISICAL_ENV ?= dev
INFISICAL_PATH ?= /
WITH_INFISICAL = INFISICAL_PROJECT_ID=$(INFISICAL_PROJECT_ID) INFISICAL_ENV=$(INFISICAL_ENV) INFISICAL_PATH=$(INFISICAL_PATH) bash scripts/with-infisical.sh

.PHONY: setup-check verify dev dev-infisical cf-dev infisical-status infisical-keys d1-list deploy-dry-run deploy-infisical arena blood-check

setup-check:
	@echo "node:      $$(node -v)"
	@if command -v infisical >/dev/null 2>&1; then echo "infisical: $$(infisical --version)"; else echo "infisical: MISSING (https://infisical.com/docs/cli/overview)"; fi
	@echo "wrangler:  $$(npx --no-install wrangler --version 2>/dev/null || echo 'MISSING (run npm ci)')"
	@if [ -n "$${INFISICAL_TOKEN:-}" ] || ( [ -n "$${INFISICAL_CLIENT_ID:-}" ] && [ -n "$${INFISICAL_CLIENT_SECRET:-}" ] ); then echo "auth:      machine identity / token env vars present"; else infisical login status 2>&1 || true; fi

verify:
	npm run verify

dev:
	npm run dev

dev-infisical:
	$(WITH_INFISICAL) -- npm run dev

cf-dev:
	$(WITH_INFISICAL) -- npx wrangler dev

infisical-status:
	infisical login status

infisical-keys:
	$(WITH_INFISICAL) --export-keys

d1-list:
	$(WITH_INFISICAL) -- npx wrangler d1 list

deploy-dry-run:
	$(WITH_INFISICAL) -- node scripts/deploy-cloudflare.mjs --dry-run

deploy-infisical:
	INFISICAL_PROJECT_ID=$(INFISICAL_PROJECT_ID) INFISICAL_ENV=prod INFISICAL_PATH=$(INFISICAL_PATH) bash scripts/with-infisical.sh -- node scripts/deploy-cloudflare.mjs

arena:
	node benchmarks/chess-kernel-arena/run-arena.mjs

blood-check:
	gh api repos/anomalyco/blood/releases/latest --jq '{tag_name,published_at}'
