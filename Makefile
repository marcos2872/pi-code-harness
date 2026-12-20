ROOT := $(abspath $(dir $(lastword $(MAKEFILE_LIST))))
PI ?= pi
GLOBAL_AGENT_DIR ?= $(HOME)/.pi/agent
ISO_AGENT_DIR ?= $(ROOT)/.pi/pi-isolated
XDG_DATA_HOME ?= $(HOME)/.local/share
SYNC_DIR ?= $(XDG_DATA_HOME)/pi-code-harness
SYNC_AGENT_DIR ?= $(GLOBAL_AGENT_DIR)
DEPS_STAMP := node_modules/.package-lock.json
BROWSER_DEPS_STAMP := browser/node_modules/.package-lock.json
PI_FLAGS ?= --no-approve
PI_ARGS ?=
COPY_AUTH ?= 1

# Opcional: sobrescrever o provider/modelo lido do settings global.
PROVIDER ?=
MODEL ?=
THINKING ?=

.PHONY: iso auth-refresh pi run models test coverage smoke benchmark clean-iso deps browser-build browser-deps sync sync-local

iso:
	@mkdir -p "$(ISO_AGENT_DIR)"
	@chmod 700 "$(ISO_AGENT_DIR)"
	@for f in models-store.json models.json; do \
		if [ -f "$(GLOBAL_AGENT_DIR)/$$f" ]; then \
			cp -f "$(GLOBAL_AGENT_DIR)/$$f" "$(ISO_AGENT_DIR)/$$f"; \
		fi; \
	done
	@if [ "$(COPY_AUTH)" = "1" ] && [ ! -f "$(ISO_AGENT_DIR)/auth.json" ] && [ -f "$(GLOBAL_AGENT_DIR)/auth.json" ]; then \
		cp "$(GLOBAL_AGENT_DIR)/auth.json" "$(ISO_AGENT_DIR)/auth.json"; \
		chmod 600 "$(ISO_AGENT_DIR)/auth.json"; \
	fi
	@PROVIDER="$(PROVIDER)" MODEL="$(MODEL)" THINKING="$(THINKING)" node -e 'const fs=require("fs");const src=process.argv[1],dst=process.argv[2];const keys=["defaultProvider","defaultModel","defaultThinkingLevel","enabledModels"];const out={};try{const s=JSON.parse(fs.readFileSync(src,"utf8"));for(const k of keys)if(s[k]!==undefined)out[k]=s[k];}catch{}if(process.env.PROVIDER)out.defaultProvider=process.env.PROVIDER;if(process.env.MODEL)out.defaultModel=process.env.MODEL;if(process.env.THINKING)out.defaultThinkingLevel=process.env.THINKING;fs.writeFileSync(dst,JSON.stringify(out,null,2)+"\n");' "$(GLOBAL_AGENT_DIR)/settings.json" "$(ISO_AGENT_DIR)/settings.json"
	@echo "iso: $(ISO_AGENT_DIR) (só catálogo de modelos + settings mínimo; sem packages/extensões globais)"

auth-refresh:
	@if [ -f "$(GLOBAL_AGENT_DIR)/auth.json" ]; then \
		cp -f "$(GLOBAL_AGENT_DIR)/auth.json" "$(ISO_AGENT_DIR)/auth.json"; \
		chmod 600 "$(ISO_AGENT_DIR)/auth.json"; \
		echo "auth atualizado em $(ISO_AGENT_DIR)/auth.json"; \
	else echo "sem $(GLOBAL_AGENT_DIR)/auth.json"; fi

deps: $(DEPS_STAMP)

$(DEPS_STAMP): package.json package-lock.json
	npm install --omit=dev --no-audit --no-fund

browser-deps: $(BROWSER_DEPS_STAMP)

$(BROWSER_DEPS_STAMP): browser/package.json browser/package-lock.json
	cd browser && npm install --no-audit --no-fund

browser-build:
	cd browser && npm install --no-audit --no-fund && npm run build

# Roda o Pi isolado com o pacote completo (harness + extensões vendorizadas).
# Ex.: make pi
#      make pi PI_ARGS='-p "responda ok"'
#      make pi PI_FLAGS=''        # permite arquivos locais do projeto (.pi/, AGENTS.md)
pi run: iso deps
	$(PI) --agent-dir "$(ISO_AGENT_DIR)" $(PI_FLAGS) -e "$(ROOT)" $(PI_ARGS)

models: iso deps
	$(PI) --agent-dir "$(ISO_AGENT_DIR)" $(PI_FLAGS) -e "$(ROOT)" --list-models $(PI_ARGS)

test: deps browser-deps
	npm test

coverage: deps browser-deps
	npm run test:coverage

smoke: deps
	bash scripts/smoke.sh

benchmark: deps
	bash scripts/benchmark.sh

sync:
	PI="$(PI)" ROOT="$(ROOT)" AGENT_DIR="$(SYNC_AGENT_DIR)" SYNC_DIR="$(SYNC_DIR)" bash scripts/sync.sh copy

sync-local: deps
	PI="$(PI)" ROOT="$(ROOT)" AGENT_DIR="$(SYNC_AGENT_DIR)" SYNC_DIR="$(SYNC_DIR)" bash scripts/sync.sh local

clean-iso:
	rm -rf "$(ISO_AGENT_DIR)"
