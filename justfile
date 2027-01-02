set shell := ["sh", "-eu", "-c"]

default:
    @just --list

# Prepare development dependencies
setup:
    blood pkg fetch

# Build the distributable executable
build:
    mkdir -p bin
    blood --frozen build -o bin/fetch-track

# Type-check the package
typecheck:
    blood --frozen check

# Lint the package
lint:
    blood --frozen lint

# Run standalone behavioral tests against the built binary
test: build
    bash tests/cli-smoke.sh ./bin/fetch-track
    python3 tests/search-parity.py ./bin/fetch-track
    python3 tests/dependency-cancellation.py ./bin/fetch-track
    python3 tests/discovery-cancellation.py ./bin/fetch-track
    python3 tests/post-download-cancellation.py ./bin/fetch-track
    python3 tests/progress-cancellation.py ./bin/fetch-track
    python3 tests/spinner.py ./bin/fetch-track
    python3 tests/release-and-prompt-parity.py ./bin/fetch-track

# Type-check, lint, and run the behavioral tests
check: typecheck lint test

# Run the built CLI
run *args: build
    ./bin/fetch-track {{ args }}

# Run the built CLI in agent mode
run-ai *args: build
    AGENT=1 ./bin/fetch-track {{ args }}

# Remove ignored, reinstallable outputs and expired scratch files
clean:
    #!/bin/sh
    set -eu
    git config --no-includes --file .cleanup --list >/dev/null
    targets=$(git config --no-includes --file .cleanup --get-all clean.path) || test "$?" -eq 1
    printf '%s\n' "$targets" | while IFS= read -r target; do
        case "$target" in
            '') continue ;;
            /*|../*|*/../*|*/..|..|.|./*|*/./*) exit 1 ;;
            */) [ -d "$target" ] && [ ! -L "${target%/}" ] || continue ;;
            *) [ -f "$target" ] && [ ! -L "$target" ] || continue ;;
        esac
        git --literal-pathspecs clean -fdX -- "$target"
    done
    if [ -d .tmp ] && [ ! -L .tmp ] && git check-ignore -q -- .tmp/; then
        find .tmp -xdev -mindepth 1 -maxdepth 1 -type f -mtime +0 -ctime +0 \
            -exec git --literal-pathspecs clean -fX -- {} +
    fi
