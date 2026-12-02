#!/usr/bin/env bash

OUT_DIR="$(pwd)"

gitzip() {
  # Uses git to zip current working directory.
  # This automatically excludes files excluded by .gitignore
  git archive HEAD -o $1.zip
}

# create_release_zip $input_dir $template-name
# Stores result in $OUT_DIR
create_release_zip() {
  pushd $1 && gitzip $2 && popd || exit
  mv "$1/$2.zip" "$OUT_DIR/$2.zip"
  echo "Zip for $1 in $OUT_DIR/$2.zip"
}

# OpenAI agents examples
create_release_zip openai-agents/tour-of-agents python-openai-agents-tour-of-agents
create_release_zip openai-agents/template python-openai-agents-template
create_release_zip openai-agents/examples python-openai-agents-examples

# Google ADK examples
create_release_zip google-adk/tour-of-agents python-google-adk-tour-of-agents
create_release_zip google-adk/template python-google-adk-template
create_release_zip google-adk/examples python-google-adk-examples

# Pydantic AI examples
create_release_zip pydantic-ai/tour-of-agents python-pydantic-ai-tour-of-agents
create_release_zip pydantic-ai/template python-pydantic-ai-template
create_release_zip pydantic-ai/examples python-pydantic-ai-examples

# LangChain Python examples
create_release_zip langchain-python/tour-of-agents python-langchain-tour-of-agents
create_release_zip langchain-python/template python-langchain-template

# Restate-only Python examples
create_release_zip python-restate-only/tour-of-agents python-restate-tour-of-agents
create_release_zip python-restate-only/template python-restate-agent-template
create_release_zip python-restate-only/examples python-restate-agent-examples


# Restate Harness examples
create_release_zip restate-harness/template typescript-restate-harness-template
create_release_zip restate-harness/examples typescript-restate-harness-examples
create_release_zip restate-harness/reference-architecture typescript-restate-harness-reference-architecture

# Vercel AI examples
create_release_zip vercel-ai/template typescript-vercel-ai-template
create_release_zip vercel-ai/nextjs-template typescript-vercel-ai-template-nextjs
create_release_zip vercel-ai/tour-of-agents typescript-vercel-ai-tour-of-agents

# Restate-only TS examples
create_release_zip typescript-restate-only/tour-of-agents typescript-restate-tour-of-agents
create_release_zip typescript-restate-only/template typescript-restate-agent-template
create_release_zip typescript-restate-only/examples typescript-restate-agent-examples
