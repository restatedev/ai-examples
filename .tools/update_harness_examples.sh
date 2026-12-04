#!/usr/bin/env bash

set -eufx -o pipefail

NEW_VERSION=$1
SELF_PATH=${BASH_SOURCE[0]:-"$(command -v -- "$0")"}
PROJECT_ROOT="$(dirname "$SELF_PATH")/.."

for project in template examples always-on-agents; do
    npm --prefix "$PROJECT_ROOT/restate-harness/$project" install "@restatedev/harness@^$NEW_VERSION"
done

# The reference architecture is an npm workspace; Restate Harness is a dependency of its core package.
npm --prefix "$PROJECT_ROOT/restate-harness/reference-architecture" install \
    --workspace @restate-agents/core "@restatedev/harness@^$NEW_VERSION"
