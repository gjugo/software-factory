# Start, stop and watch the collie factory server. Run from factory/ (`make start`) or anywhere (`make -C factory start`).
# Flags for start: `make start DRY=1` (dry run), `make start LAN=1` (dashboard on the local network).

# Port and state folder come from config.json (FACTORY_HOME overrides the folder), as in server.mjs.
PORT     := $(shell node -p "require('./config.json').port")
HOME_DIR := $(or $(FACTORY_HOME),$(shell node -p "require('./config.json').home.replace(/^~/, require('os').homedir())"))
LOG      := $(HOME_DIR)/server.log
URL      := http://127.0.0.1:$(PORT)
FLAGS    := $(if $(DRY),--dry-run) $(if $(LAN),--lan)
UP       := curl -sf -o /dev/null $(URL)/api/state

.PHONY: start stop restart status logs open help
.DEFAULT_GOAL := help

help:
	@echo "make start [DRY=1] [LAN=1]   start the server detached"
	@echo "make stop                    stop it (running sessions go back in line)"
	@echo "make restart [DRY=1] [LAN=1] stop, then start"
	@echo "make status                  up/down, columns, agents"
	@echo "make logs                    follow $(LOG)"
	@echo "make open                    open the dashboard"

# gh sign-in is checked by the server itself; a failed start shows its message from the log.
start:
	@if $(UP); then echo "Already running: $(URL)"; exit 0; fi; \
	node bin/gcloud-check.mjs || { \
	  if [ -t 0 ]; then echo "Opening gcloud auth login..."; gcloud auth login || exit 1; \
	  else echo "Sign in later from the dashboard, or run gcloud auth login."; fi; }; \
	[ -d node_modules/@lydell/node-pty ] || npm ci --no-fund --no-audit; \
	mkdir -p $(HOME_DIR); \
	nohup node server.mjs $(FLAGS) >> $(LOG) 2>&1 & \
	for i in $$(seq 20); do $(UP) && { echo "Factory up: $(URL) $(FLAGS)"; exit 0; }; sleep 1; done; \
	echo "Factory did not start; last log lines:"; tail -n 20 $(LOG); exit 1

stop:
	@$(UP) || { echo "Not running"; exit 0; }; \
	curl -s -X POST -H 'x-factory: 1' $(URL)/api/shutdown >/dev/null; \
	for i in $$(seq 15); do $(UP) || { echo "Factory stopped"; exit 0; }; sleep 1; done; \
	echo "Still running after 15s"; exit 1

restart: stop start

status:
	@node bin/status.mjs

logs:
	@tail -n 50 -f $(LOG)

open:
	@open $(URL)
