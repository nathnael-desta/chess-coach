INFISICAL_PROJECT_ID ?= 5588f971-1fcd-43f6-bc1e-65c98624c23b
INFISICAL_ENV ?= dev
INFISICAL_PATH ?= /

.PHONY: verify dev dev-infisical cf-dev infisical-status infisical-keys d1-list deploy-infisical arena blood-check

verify:
	npm run verify

dev:
	npm run dev

dev-infisical:
	infisical run --projectId $(INFISICAL_PROJECT_ID) --env $(INFISICAL_ENV) --path $(INFISICAL_PATH) -- npm run dev

cf-dev:
	infisical run --projectId $(INFISICAL_PROJECT_ID) --env $(INFISICAL_ENV) --path $(INFISICAL_PATH) -- npx wrangler dev

infisical-status:
	infisical login status

infisical-keys:
	infisical export --projectId $(INFISICAL_PROJECT_ID) --env $(INFISICAL_ENV) --path $(INFISICAL_PATH) --format json | node -e 'const d=JSON.parse(require("node:fs").readFileSync(0,"utf8")); console.log(d.map(s=>s.key).sort().join("\n"))'

d1-list:
	infisical run --projectId $(INFISICAL_PROJECT_ID) --env $(INFISICAL_ENV) --path $(INFISICAL_PATH) -- npx wrangler d1 list

deploy-infisical:
	infisical run --projectId $(INFISICAL_PROJECT_ID) --env prod --path $(INFISICAL_PATH) -- npx wrangler deploy

arena:
	node benchmarks/chess-kernel-arena/run-arena.mjs

blood-check:
	gh api repos/anomalyco/blood/releases/latest --jq '{tag_name,published_at}'
